import { FormEvent, useEffect, useMemo, useState } from "react";
import { supabase, isSupabaseConfigured } from "./lib/supabase";
import { MonthlyReport } from "./MonthlyReport";
import {
  Wallet, ArrowDownLeft, ArrowUpRight, Users, UserRound, Plus,
  LogOut, LayoutDashboard, Receipt, PiggyBank, CalendarDays,
  Settings, Menu, X, TrendingUp, Eye, EyeOff, Copy, Check
} from "lucide-react";

type Profile = { id: string; display_name: string | null };
type Tx = {
  id: string; title: string; amount: number; type: "income" | "expense";
  category: string; occurred_on: string; scope: "personal" | "shared";
};
type View = "dashboard" | "transactions" | "household";
const money = (n: number) => new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", maximumFractionDigits: 0
}).format(n);

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [transactions, setTransactions] = useState<Tx[]>([]);
  const [view, setView] = useState<View>("dashboard");
  const [scope, setScope] = useState<"all" | "personal" | "shared">("all");
  const [loading, setLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [showBalance, setShowBalance] = useState(true);
  const [household, setHousehold] = useState<any>(null);
  const [inviteCode, setInviteCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [form, setForm] = useState({
    title: "", amount: "", type: "expense" as "income" | "expense",
    category: "Otros", occurred_on: new Date().toISOString().slice(0, 10),
    scope: "personal" as "personal" | "shared"
  });

  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session?.user) loadData();
    else { setProfile(null); setTransactions([]); setHousehold(null); }
  }, [session]);

  async function loadData() {
    if (!supabase || !session?.user) return;
    const [p, t, h] = await Promise.all([
      supabase.from("profiles").select("id,display_name").eq("id", session.user.id).maybeSingle(),
      supabase.from("transactions").select("*").order("occurred_on", { ascending: false }).limit(100),
      supabase.from("household_members").select("household:households(id,name,invite_code)").limit(1).maybeSingle()
    ]);
    if (p.data) setProfile(p.data);
    if (t.data) setTransactions(t.data as Tx[]);
    if (h.data?.household) setHousehold(h.data.household);
    else setHousehold(null);
    if (p.error || t.error) setMessage(p.error?.message || t.error?.message || "");
  }

  async function authenticate(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setMessage("");
    if (authMode === "register") {
      const { error } = await supabase.auth.signUp({
        email: authEmail, password: authPassword,
        options: { data: { display_name: displayName } }
      });
      setMessage(error ? error.message : "Cuenta creada. Si la confirmación por correo está activada, revisá tu bandeja de entrada.");
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email: authEmail, password: authPassword });
      if (error) setMessage(error.message);
    }
  }

  async function addTransaction(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const amount = Number(form.amount);
    if (!form.title.trim() || !Number.isFinite(amount) || amount <= 0) {
      setMessage("Ingresá una descripción y un valor mayor que cero."); return;
    }
    const payload: any = {
      title: form.title.trim(), amount, type: form.type, category: form.category,
      occurred_on: form.occurred_on, scope: form.scope,
      owner_id: session.user.id,
      household_id: form.scope === "shared" ? household?.id : null
    };
    const { error } = await supabase.from("transactions").insert(payload);
    if (error) setMessage(error.message);
    else {
      setShowForm(false); setForm({ ...form, title: "", amount: "" });
      setMessage("Movimiento guardado."); await loadData();
    }
  }

  async function createHousehold(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    const name = (e.target as any).householdName.value;
    const { data, error } = await supabase.rpc("create_household", { p_name: name });
    setMessage(error ? error.message : "Espacio compartido creado. Compartí el código con tu pareja.");
    if (data) await loadData();
  }

  async function joinHousehold(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    const { error } = await supabase.rpc("join_household", { p_invite_code: inviteCode.trim().toUpperCase() });
    setMessage(error ? error.message : "Te uniste al espacio compartido.");
    if (!error) { setInviteCode(""); await loadData(); }
  }

  const filtered = useMemo(() => transactions.filter(t => scope === "all" || t.scope === scope), [transactions, scope]);
  const currentMonth = new Date().toISOString().slice(0, 7);
  const monthly = filtered.filter(t => t.occurred_on.slice(0, 7) === currentMonth);
  const income = monthly.filter(t => t.type === "income").reduce((s, t) => s + Number(t.amount), 0);
  const expenses = monthly.filter(t => t.type === "expense").reduce((s, t) => s + Number(t.amount), 0);
  const balance = income - expenses;

  const preview = new URLSearchParams(window.location.search).get("informe");
  if (preview) {
    const sample: Tx[] = preview === "vacio" ? [] : [
      { id: "1", title: "Sueldo", amount: 3200000, type: "income", category: "Sueldo", occurred_on: "2026-12-01", scope: "personal" },
      { id: "2", title: "Mercado", amount: 450000, type: "expense", category: "Alimentación", occurred_on: "2026-12-03", scope: "shared" },
      { id: "3", title: "Bus", amount: 180000, type: "expense", category: "Transporte", occurred_on: "2026-12-04", scope: "personal" },
      { id: "4", title: "Luz", amount: 90000, type: "expense", category: "Servicios", occurred_on: "2026-12-06", scope: "shared" },
      { id: "5", title: "Cine", amount: 120000, type: "expense", category: "Entretenimiento", occurred_on: "2026-12-08", scope: "personal" },
    ];
    return <div className="preview-report"><MonthlyReport transactions={sample} scope="all" /></div>;
  }

  if (!isSupabaseConfigured) return <SetupScreen />;
  if (loading) return <div className="center-screen">Cargando Mi Finanzas…</div>;
  if (!session) return <AuthScreen mode={authMode} setMode={setAuthMode}
    email={authEmail} setEmail={setAuthEmail} password={authPassword} setPassword={setAuthPassword}
    name={displayName} setName={setDisplayName} onSubmit={authenticate} message={message} />;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? "open" : ""}`}>
        <div className="brand"><div className="brand-mark"><Wallet size={21}/></div><span>mi<span className="brand-accent">finanzas</span></span>
          <button className="icon-btn mobile-close" onClick={() => setMobileNav(false)}><X/></button>
        </div>
        <div className="workspace-label">ESPACIO PERSONAL</div>
        <nav>
          <NavButton icon={<LayoutDashboard/>} label="Dashboard" active={view === "dashboard"} onClick={() => {setView("dashboard");setMobileNav(false)}}/>
          <NavButton icon={<Receipt/>} label="Movimientos" active={view === "transactions"} onClick={() => {setView("transactions");setMobileNav(false)}}/>
          <NavButton icon={<Users/>} label="Espacio compartido" active={view === "household"} onClick={() => {setView("household");setMobileNav(false)}}/>
        </nav>
        <div className="sidebar-bottom">
          <div className="profile-mini"><div className="avatar">{(profile?.display_name || session.user.email || "U").slice(0,1).toUpperCase()}</div>
            <div className="profile-copy"><strong>{profile?.display_name || "Mi perfil"}</strong><span>{session.user.email}</span></div>
          </div>
          <button className="nav-button" onClick={() => supabase?.auth.signOut()}><LogOut size={18}/> Cerrar sesión</button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-btn mobile-menu" onClick={() => setMobileNav(true)}><Menu/></button>
          <div><span className="eyebrow">CONTROL FINANCIERO PERSONAL</span><h1>{view === "dashboard" ? "Resumen general" : view === "transactions" ? "Movimientos" : "Espacio compartido"}</h1></div>
          <button className="primary-btn top-add" onClick={() => setShowForm(true)}><Plus size={17}/> Nuevo movimiento</button>
        </header>

        {message && <div className="notice" role="status">{message}<button onClick={() => setMessage("")}>×</button></div>}

        {view !== "household" && <div className="scope-tabs">
          <button className={scope === "all" ? "selected" : ""} onClick={() => setScope("all")}>Todos</button>
          <button className={scope === "personal" ? "selected" : ""} onClick={() => setScope("personal")}>Personales</button>
          <button className={scope === "shared" ? "selected" : ""} onClick={() => setScope("shared")}>Compartidos</button>
        </div>}

        {view === "dashboard" && <>
          <section className="summary-grid">
            <SummaryCard title="Ingresos del mes" amount={money(income)} icon={<ArrowDownLeft/>} tone="green" note="Movimientos registrados"/>
            <SummaryCard title="Gastos del mes" amount={money(expenses)} icon={<ArrowUpRight/>} tone="red" note="Movimientos registrados"/>
            <div className="summary-card balance-card"><div className="card-top"><span>Balance registrado</span><button className="eye-btn" onClick={() => setShowBalance(!showBalance)}>{showBalance ? <Eye size={17}/> : <EyeOff size={17}/>}</button></div><strong>{showBalance ? money(balance) : "••••••••"}</strong><small>Ingresos menos gastos</small></div>
          </section>
          <MonthlyReport transactions={monthly} scope={scope} />
          <section className="content-grid">
            <div className="panel transactions-panel">
              <div className="panel-heading"><div><span className="eyebrow">ACTIVIDAD RECIENTE</span><h2>Últimos movimientos</h2></div><button className="text-btn" onClick={() => setView("transactions")}>Ver todos</button></div>
              <TransactionList items={filtered.slice(0,6)}/>
            </div>
            <div className="panel insight-panel">
              <div className="panel-heading"><div><span className="eyebrow">ESTADO ACTUAL</span><h2>Tu dinero</h2></div><div className="insight-icon"><TrendingUp/></div></div>
              <div className="insight-number">{money(balance)}</div>
              <p>Balance de los movimientos que has registrado en esta vista.</p>
              <div className="progress-line"><span style={{width: `${income > 0 ? Math.min(100, expenses / income * 100) : 0}%`}}/></div>
              <div className="progress-caption"><span>Gastos / ingresos</span><strong>{income > 0 ? Math.round(expenses / income * 100) : 0}%</strong></div>
              <div className="tip-box"><PiggyBank size={19}/><span>Registrá tus movimientos para construir un historial financiero confiable.</span></div>
            </div>
          </section>
        </>}

        {view === "transactions" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">REGISTRO</span><h2>Todos tus movimientos</h2></div><span className="count-pill">{filtered.length} registros</span></div>
          <TransactionList items={filtered}/>
        </section>}

        {view === "household" && <section className="panel household-panel">
          <div className="panel-heading"><div><span className="eyebrow">FINANZAS EN EQUIPO</span><h2>Espacio compartido</h2></div><Users className="section-icon"/></div>
          <p className="muted">Creá un espacio para vos y tu pareja. Los movimientos compartidos serán visibles para los integrantes; los personales seguirán siendo privados.</p>
          {household ? <div className="invite-card">
            <span className="eyebrow">CÓDIGO DE INVITACIÓN</span><div className="invite-code">{household.invite_code}</div>
            <button className="secondary-btn" onClick={() => {navigator.clipboard?.writeText(household.invite_code);setCopied(true);setTimeout(()=>setCopied(false),1600)}}>{copied ? <Check size={16}/> : <Copy size={16}/>} {copied ? "Copiado" : "Copiar código"}</button>
            <p>Enviá este código a tu pareja. Debe crear su propia cuenta y unirse desde esta misma sección.</p>
          </div> : <div className="household-actions">
            <form onSubmit={createHousehold} className="mini-form"><h3>Crear espacio</h3><label>Nombre del espacio<input name="householdName" placeholder="Ej. Finanzas de casa" required/></label><button className="primary-btn">Crear espacio compartido</button></form>
            <form onSubmit={joinHousehold} className="mini-form"><h3>Unirme a un espacio</h3><label>Código de invitación<input value={inviteCode} onChange={e=>setInviteCode(e.target.value)} placeholder="Ingresá el código" required/></label><button className="secondary-btn">Unirme</button></form>
          </div>}
        </section>}
      </main>

      {showForm && <div className="modal-backdrop" onMouseDown={e => {if(e.target === e.currentTarget)setShowForm(false)}}>
        <form className="modal" onSubmit={addTransaction}>
          <div className="modal-heading"><div><span className="eyebrow">NUEVO REGISTRO</span><h2>Agregar movimiento</h2></div><button type="button" className="icon-btn" onClick={() => setShowForm(false)}><X/></button></div>
          <div className="type-switch"><button type="button" className={form.type==="expense"?"active expense":""} onClick={()=>setForm({...form,type:"expense"})}>Gasto</button><button type="button" className={form.type==="income"?"active income":""} onClick={()=>setForm({...form,type:"income"})}>Ingreso</button></div>
          <label>Descripción<input value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="Ej. Mercado, sueldo, transporte" required/></label>
          <label>Valor en pesos colombianos<input type="number" min="1" step="1" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})} placeholder="0" required/></label>
          <div className="form-row"><label>Categoría<select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{(form.type==="income"?["Sueldo","Ingreso extra","Bonificación","Negocio","Otros"]:["Alimentación","Transporte","Vivienda","Servicios","Salud","Educación","Entretenimiento","Compras personales","Deudas","Otros"]).map(c=><option key={c}>{c}</option>)}</select></label><label>Fecha<input type="date" value={form.occurred_on} onChange={e=>setForm({...form,occurred_on:e.target.value})} required/></label></div>
          <label>Tipo de movimiento<select value={form.scope} onChange={e=>setForm({...form,scope:e.target.value as any})}><option value="personal">Personal — privado</option><option value="shared" disabled={!household}>Compartido — visible para el hogar</option></select></label>
          {!household && <small className="field-hint">Primero creá o uníte a un espacio compartido para registrar gastos del hogar.</small>}
          <button className="primary-btn submit-btn"><Plus size={17}/> Guardar movimiento</button>
        </form>
      </div>}
    </div>
  );
}

function NavButton({icon,label,active,onClick}:any){return <button className={`nav-button ${active?"active":""}`} onClick={onClick}>{icon}<span>{label}</span></button>}
function SummaryCard({title,amount,icon,tone,note}:any){return <div className="summary-card"><div className="card-top"><span>{title}</span><div className={`metric-icon ${tone}`}>{icon}</div></div><strong>{amount}</strong><small>{note}</small></div>}
function TransactionList({items}:{items:Tx[]}) {
  if (!items.length) return <div className="empty-state"><div className="empty-icon"><Receipt/></div><strong>Aún no hay movimientos</strong><span>Cuando registres ingresos o gastos, aparecerán aquí.</span></div>;
  return <div className="transaction-list">{items.map(t=><div className="transaction-row" key={t.id}><div className={`transaction-icon ${t.type}`}>{t.type==="income"?<ArrowDownLeft/>:<ArrowUpRight/>}</div><div className="transaction-info"><strong>{t.title}</strong><span>{t.category} · {new Date(t.occurred_on+"T12:00:00").toLocaleDateString("es-CO")} · {t.scope==="shared"?"Compartido":"Personal"}</span></div><strong className={`transaction-amount ${t.type}`}>{t.type==="income"?"+":"−"}{money(Number(t.amount))}</strong></div>)}</div>;
}
function AuthScreen({mode,setMode,email,setEmail,password,setPassword,name,setName,onSubmit,message}:any) {
  return <div className="auth-layout"><div className="auth-decoration"><div className="brand light"><div className="brand-mark"><Wallet/></div><span>mi<span className="brand-accent">finanzas</span></span></div><div className="auth-hero"><span className="eyebrow">TUS FINANZAS, BAJO CONTROL</span><h1>Entendé tu dinero.<br/><em>Decidí mejor.</em></h1><p>Un solo lugar para organizar tus ingresos, gastos y metas personales o compartidas.</p><div className="auth-points"><span><UserRound/> Perfiles independientes</span><span><Users/> Finanzas compartidas</span><span><CalendarDays/> Historial organizado</span></div></div><div className="auth-foot">MI FINANZAS · CONTROL PERSONAL</div></div><div className="auth-form-wrap"><form className="auth-form" onSubmit={onSubmit}><span className="eyebrow">{mode==="login"?"BIENVENIDO DE NUEVO":"EMPEZÁ A ORGANIZARTE"}</span><h2>{mode==="login"?"Iniciar sesión":"Crear tu cuenta"}</h2><p>{mode==="login"?"Ingresá para consultar tus finanzas.":"Creá tu cuenta personal para empezar."}</p>{mode==="register"&&<label>Nombre<input value={name} onChange={e=>setName(e.target.value)} placeholder="Tu nombre" required/></label>}<label>Correo electrónico<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="correo@ejemplo.com" required/></label><label>Contraseña<input type="password" minLength={8} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Mínimo 8 caracteres" required/></label>{message&&<div className="notice">{message}</div>}<button className="primary-btn auth-submit">{mode==="login"?"Entrar":"Crear cuenta"}</button><div className="auth-toggle">{mode==="login"?"¿Todavía no tenés cuenta?":"¿Ya tenés cuenta?"} <button type="button" onClick={()=>setMode(mode==="login"?"register":"login")}>{mode==="login"?"Registrate":"Iniciá sesión"}</button></div></form></div></div>;
}
function SetupScreen(){return <div className="setup-screen"><div className="setup-card"><div className="brand"><div className="brand-mark"><Wallet/></div><span>mi<span className="brand-accent">finanzas</span></span></div><h1>Conectemos tu base de datos</h1><p>El proyecto está preparado. Para iniciar sesión y guardar movimientos, configurá Supabase.</p><ol><li>Creá un proyecto en Supabase.</li><li>Ejecutá el archivo <code>supabase/schema.sql</code> en SQL Editor.</li><li>Copiá <code>.env.example</code> como <code>.env</code> y completá URL y clave anon.</li><li>Ejecutá <code>npm install</code> y <code>npm run dev</code>.</li></ol><p className="muted">No pongás nunca la clave service_role en el frontend.</p></div></div>}
