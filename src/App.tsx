import { FormEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase, isSupabaseConfigured } from "./lib/supabase";
import { getPendingTransactions, queueTransaction, removePendingTransaction } from "./offline";
import {
  Wallet, ArrowDownLeft, ArrowUpRight, Users, UserRound, Plus,
  LogOut, LayoutDashboard, Receipt, PiggyBank, CalendarDays,
  Menu, X, TrendingUp, Eye, EyeOff, Copy, Check, Pencil, Trash2, History, RefreshCw,
  KeyRound, Phone, MapPin, Settings, Sun, Moon, Palette
} from "lucide-react";
import "./dev-mode.css";

const DEV_MODE_STORAGE_KEY = "dev_mode_active";
const SESSION_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_WARNING_MS = 3 * 60 * 1000;
const SESSION_EXPIRY_STORAGE_PREFIX = "session_expires_at:";
const THEME_STORAGE_KEY = "mi-finanzas-theme";
const expenseCategories = ["Alimentación", "Transporte", "Vivienda", "Servicios", "Salud", "Educación", "Entretenimiento", "Compras personales", "Deudas", "Otros"];
const incomeCategories = ["Sueldo", "Ingreso extra", "Bonificación", "Negocio", "Otros"];
const devPassword = import.meta.env.VITE_DEV_PASSWORD || "MaiMaiDev";
const MonthlyReport = lazy(() => import("./MonthlyReport").then(({ MonthlyReport }) => ({ default: MonthlyReport })));
const formatAuthError = (message: string) =>
  /email rate limit exceeded/i.test(message)
    ? "Supabase limitó temporalmente los correos de registro. Espera antes de volver a intentarlo o configura un proveedor SMTP propio en Supabase. Si ya recibiste el correo, confirma la cuenta e inicia sesión."
    : message;

type Profile = { id: string; display_name: string | null; phone: string | null; address: string | null };
type Household = {
  id: string; name: string; invite_code: string; created_by: string;
  members?: Array<{ user_id: string; role: "owner" | "member" }>;
};
type ThemeId = "dark-emerald" | "dark-midnight" | "light-minimal" | "light-warm";
type Tx = {
  id: string; owner_id: string; title: string; amount: number; type: "income" | "expense";
  category: string; occurred_on: string; scope: "personal" | "shared";
  household_id?: string | null; paid_by?: string | null;
};
type View = "dashboard" | "transactions" | "household" | "budgets" | "goals" | "debts" | "recurring" | "activity" | "profile" | "settings";
type Budget = { id: string; owner_id: string; scope: "personal" | "shared"; category: string; month: string; amount: number; household_id?: string | null };
type Goal = { id: string; owner_id: string; scope: "personal" | "shared"; name: string; target_amount: number; saved_amount: number; target_date: string | null };
type Debt = { id: string; owner_id: string; scope: "personal" | "shared"; creditor: string; original_amount: number; balance: number; interest_rate: number | null; due_date: string | null };
type RecurringFrequency = "weekly" | "monthly" | "yearly";
type RecurringItem = {
  id: string; owner_id: string; household_id: string | null; scope: "personal" | "shared";
  type: "income" | "expense"; title: string; amount: number; category: string;
  next_date: string; frequency: RecurringFrequency; active: boolean;
};
type ActivityLogEntry = {
  id: number;
  entity_table: string;
  entity_id: string | null;
  operation: "INSERT" | "UPDATE" | "DELETE";
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  created_at: string;
};
const recurringFrequencyLabels: Record<RecurringFrequency, string> = {
  weekly: "Semanal",
  monthly: "Mensual",
  yearly: "Anual"
};
function localDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
function nextRecurringDate(dateValue: string, frequency: RecurringFrequency): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (!match) throw new Error("La fecha programada no es válida.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error("La fecha programada no es válida.");
  }
  if (frequency === "weekly") {
    date.setUTCDate(date.getUTCDate() + 7);
    return date.toISOString().slice(0, 10);
  }
  const nextYear = frequency === "yearly" ? year + 1 : year + Math.floor(month / 12);
  const nextMonth = frequency === "yearly" ? month - 1 : month % 12;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(nextYear, nextMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}
async function recurringOccurrenceKey(ownerId: string, itemId: string, occurrenceDate: string): Promise<string> {
  const input = new TextEncoder().encode(`mi-finanzas:recurring:v1:${ownerId}:${itemId}:${occurrenceDate}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  const bytes = new Uint8Array(digest).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const activityEntityLabels: Record<string, string> = {
  profiles: "perfil",
  households: "espacio compartido",
  household_members: "integrante del espacio compartido",
  household_invites: "invitación",
  transactions: "movimiento",
  accounts: "cuenta",
  categories: "categoría",
  budgets: "presupuesto",
  savings_goals: "meta de ahorro",
  credit_cards: "tarjeta",
  debt_accounts: "deuda",
  recurring_items: "movimiento recurrente"
};
const activityFieldLabels: Record<string, string> = {
  display_name: "Nombre",
  phone: "Teléfono",
  address: "Dirección",
  name: "Nombre",
  title: "Descripción",
  amount: "Valor",
  type: "Tipo",
  category: "Categoría",
  occurred_on: "Fecha",
  scope: "Ámbito",
  month: "Mes",
  target_amount: "Valor objetivo",
  saved_amount: "Valor ahorrado",
  target_date: "Fecha objetivo",
  creditor: "Acreedor",
  original_amount: "Valor original",
  balance: "Saldo",
  interest_rate: "Interés",
  due_date: "Vencimiento",
  role: "Rol",
  active: "Activo",
  frequency: "Frecuencia",
  next_date: "Próxima fecha",
  kind: "Tipo",
  credit_limit: "Límite",
  used_balance: "Saldo utilizado",
  cut_day: "Día de corte",
  due_day: "Día de pago"
};
const activityCurrencyFields = new Set([
  "amount", "target_amount", "saved_amount", "original_amount", "balance", "credit_limit", "used_balance"
]);

function activityValueLabel(field: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (activityCurrencyFields.has(field) && Number.isFinite(Number(value))) return money(Number(value));
  if (field === "type") return value === "income" ? "Ingreso" : value === "expense" ? "Gasto" : String(value);
  if (field === "scope") return value === "shared" ? "Compartido" : value === "personal" ? "Personal" : String(value);
  if (typeof value === "boolean") return value ? "Sí" : "No";
  return String(value);
}

function activityChanges(entry: ActivityLogEntry): Array<{ label: string; value: string }> {
  const before = entry.old_data ?? {};
  const after = entry.new_data ?? {};
  const snapshot = entry.operation === "DELETE" ? before : after;
  return Object.entries(activityFieldLabels).flatMap(([field, label]) => {
    if (entry.operation === "UPDATE" && JSON.stringify(before[field]) === JSON.stringify(after[field])) return [];
    if (!(field in snapshot)) return [];
    const newValue = activityValueLabel(field, snapshot[field]);
    const value = entry.operation === "UPDATE"
      ? `${activityValueLabel(field, before[field])} → ${newValue}`
      : newValue;
    return [{ label, value }];
  });
}
const money = (n: number) => new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", maximumFractionDigits: 0
}).format(n);
function splitSharedExpense(
  amount: number,
  paidById: string | null | undefined,
  currentUserId: string | undefined
): { currentUserShare: number; otherMemberShare: number } | null {
  if (!paidById) return null;
  const total = Math.round(amount);
  const payerShare = Math.floor(total / 2);
  const currentUserShare = paidById === currentUserId ? payerShare : total - payerShare;
  return {
    currentUserShare,
    otherMemberShare: total - currentUserShare
  };
}
function householdMemberLabel(memberId: string | null | undefined, currentUserId: string | undefined): string {
  if (!memberId) return "Sin registrar";
  return memberId === currentUserId ? "Tú" : "Otro integrante";
}
const formatCountdown = (seconds: number) =>
  `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
const themeOptions: Array<{ id: ThemeId; name: string; description: string }> = [
  { id: "dark-emerald", name: "Oscuro Esmeralda", description: "Verde bosque y acentos menta." },
  { id: "dark-midnight", name: "Oscuro Medianoche", description: "Pizarra profunda con acentos cian." },
  { id: "light-minimal", name: "Claro Minimalista", description: "Superficies blancas y verde bosque." },
  { id: "light-warm", name: "Claro Cálido / Arena", description: "Tonos crema y acentos esmeralda." }
];

async function fetchAllTransactions(client: NonNullable<typeof supabase>): Promise<Tx[]> {
  const pageSize = 500;
  const transactions: Tx[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client.from("transactions").select("*")
      .order("occurred_on", { ascending: false }).order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as Tx[];
    transactions.push(...page);
    if (page.length < pageSize) return transactions;
  }
}

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [transactions, setTransactions] = useState<Tx[]>([]);
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [debts, setDebts] = useState<Debt[]>([]);
  const [recurringItems, setRecurringItems] = useState<RecurringItem[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState("");
  const [view, setView] = useState<View>("dashboard");
  const [scope, setScope] = useState<"all" | "personal" | "shared">("all");
  const [loading, setLoading] = useState(true);
  const [devLoginRequested, setDevLoginRequested] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [authError, setAuthError] = useState(false);
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [message, setMessage] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<Tx | null>(null);
  const [editingBudget, setEditingBudget] = useState<Budget | null>(null);
  const [editingGoal, setEditingGoal] = useState<Goal | null>(null);
  const [editingDebt, setEditingDebt] = useState<Debt | null>(null);
  const [editingRecurring, setEditingRecurring] = useState<RecurringItem | null>(null);
  const [recurringType, setRecurringType] = useState<RecurringItem["type"]>("expense");
  const [recurringCategory, setRecurringCategory] = useState(expenseCategories[0]);
  const [recurringSaveBusy, setRecurringSaveBusy] = useState(false);
  const [processingRecurringId, setProcessingRecurringId] = useState<string | null>(null);
  const [recurringPayers, setRecurringPayers] = useState<Record<string, string>>({});
  const [mobileNav, setMobileNav] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<ThemeId>(() => {
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    return themeOptions.find(option => option.id === storedTheme)?.id ?? "dark-emerald";
  });
  const [showBalance, setShowBalance] = useState(true);
  const [household, setHousehold] = useState<Household | null>(null);
  const [editingHousehold, setEditingHousehold] = useState(false);
  const [householdName, setHouseholdName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [passwordRecoveryMode, setPasswordRecoveryMode] = useState(
    () => new URLSearchParams(window.location.search).get("reset-password") === "1"
  );
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [form, setForm] = useState({
    title: "", amount: "", type: "expense" as "income" | "expense",
    category: "Otros", occurred_on: new Date().toISOString().slice(0, 10),
    scope: "personal" as "personal" | "shared", paid_by: ""
  });
  const [pendingCount, setPendingCount] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const [sessionRemaining, setSessionRemaining] = useState<number | null>(null);
  const [sessionWarning, setSessionWarning] = useState(false);
  const timeoutSignOutStarted = useRef(false);
  const [devMode, setDevMode] = useState(() => sessionStorage.getItem(DEV_MODE_STORAGE_KEY) === "true");
  const canWrite = Boolean(supabase && session?.user);
  const isDarkTheme = theme.startsWith("dark-");

  function activateDevMode() {
    sessionStorage.setItem(DEV_MODE_STORAGE_KEY, "true");
    setDevMode(true);
    setMessage("");
    setAuthError(false);
  }

  function clearAuthMessage() {
    setMessage("");
    setAuthError(false);
  }

  const signOut = useCallback(async (localOnly = false): Promise<boolean> => {
    if (!supabase) return true;
    try {
      const { error } = await supabase.auth.signOut({ scope: localOnly ? "local" : "global" });
      if (error) {
        setMessage(error.message);
        return false;
      }
      if (session?.user?.id) {
        localStorage.removeItem(`${SESSION_EXPIRY_STORAGE_PREFIX}${session.user.id}`);
      }
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo cerrar la sesión.");
      return false;
    }
  }, [session?.user?.id]);

  function renewSessionTimer() {
    if (!session?.user?.id) return;
    const expiresAt = Date.now() + SESSION_TIMEOUT_MS;
    localStorage.setItem(`${SESSION_EXPIRY_STORAGE_PREFIX}${session.user.id}`, String(expiresAt));
    setSessionExpiresAt(expiresAt);
    setSessionRemaining(SESSION_TIMEOUT_MS / 1000);
    setSessionWarning(false);
  }

  function toggleColorMode() {
    setTheme(currentTheme => {
      if (currentTheme === "dark-midnight") return "light-warm";
      if (currentTheme === "light-warm") return "dark-midnight";
      if (currentTheme === "light-minimal") return "dark-emerald";
      return "light-minimal";
    });
  }

  async function exitDevMode() {
    if (session?.user && !(await signOut())) return;
    sessionStorage.removeItem(DEV_MODE_STORAGE_KEY);
    setDevMode(false);
    setShowForm(false);
    setDevLoginRequested(false);
    setView("dashboard");
  }

  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    const client = supabase;
    const { data: listener } = client.auth.onAuthStateChange((event, next) => {
      if (event === "PASSWORD_RECOVERY") setPasswordRecoveryMode(true);
      if (event === "SIGNED_IN" && next?.user) {
        const expiresAt = Date.now() + SESSION_TIMEOUT_MS;
        localStorage.setItem(`${SESSION_EXPIRY_STORAGE_PREFIX}${next.user.id}`, String(expiresAt));
        setSessionExpiresAt(expiresAt);
        setSessionRemaining(SESSION_TIMEOUT_MS / 1000);
        setSessionWarning(false);
      }
      setSession(next);
    });
    let active = true;
    async function initializeSession() {
      try {
        const { data, error } = await client.auth.getSession();
        if (!active) return;
        if (error) setMessage(error.message);
        else setSession(data.session);
      } catch (error) {
        if (active) setMessage(error instanceof Error ? error.message : "No se pudo recuperar la sesión.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void initializeSession();
    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const closeOnOutsideClick = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileMenuRef.current?.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!sidebarExpanded) setProfileMenuOpen(false);
  }, [sidebarExpanded]);

  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId) {
      setSessionExpiresAt(null);
      setSessionRemaining(null);
      setSessionWarning(false);
      return;
    }

    const storageKey = `${SESSION_EXPIRY_STORAGE_PREFIX}${userId}`;
    const storedExpiry = Number(localStorage.getItem(storageKey));
    const expiresAt = Number.isFinite(storedExpiry) && storedExpiry > 0
      ? storedExpiry
      : Date.now() + SESSION_TIMEOUT_MS;
    if (!Number.isFinite(storedExpiry) || storedExpiry <= 0) {
      localStorage.setItem(storageKey, String(expiresAt));
    }
    setSessionExpiresAt(expiresAt);
  }, [session?.user?.id]);

  useEffect(() => {
    if (!session?.user?.id || sessionExpiresAt === null) return;
    timeoutSignOutStarted.current = false;
    const storageKey = `${SESSION_EXPIRY_STORAGE_PREFIX}${session.user.id}`;

    const updateCountdown = () => {
      const secondsLeft = Math.max(0, Math.ceil((sessionExpiresAt - Date.now()) / 1000));
      setSessionRemaining(secondsLeft);
      setSessionWarning(secondsLeft > 0 && secondsLeft * 1000 <= SESSION_WARNING_MS);
      if (secondsLeft === 0 && !timeoutSignOutStarted.current) {
        timeoutSignOutStarted.current = true;
        setMessage("Tu sesión se cerró automáticamente después de 10 minutos.");
        void signOut(true);
      }
    };

    updateCountdown();
    const intervalId = window.setInterval(updateCountdown, 1000);
    const syncExpiry = (event: StorageEvent) => {
      if (event.key === storageKey && event.newValue) {
        const expiresAt = Number(event.newValue);
        if (Number.isFinite(expiresAt) && expiresAt > 0) setSessionExpiresAt(expiresAt);
      }
    };
    const checkOnReturn = () => {
      if (document.visibilityState === "visible") updateCountdown();
    };
    window.addEventListener("storage", syncExpiry);
    document.addEventListener("visibilitychange", checkOnReturn);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("storage", syncExpiry);
      document.removeEventListener("visibilitychange", checkOnReturn);
    };
  }, [session?.user?.id, sessionExpiresAt, signOut]);

  useEffect(() => {
    if (session?.user) loadData();
    else {
      setProfile(null);
      setTransactions([]);
      setBudgets([]);
      setGoals([]);
      setDebts([]);
      setActivityLogs([]);
      setHousehold(null);
      setPendingCount(0);
    }
  }, [session]);

  useEffect(() => {
    if (view !== "activity" || !session?.user || !supabase) return;
    let active = true;
    async function loadActivity(client: NonNullable<typeof supabase>) {
      setActivityLoading(true);
      setActivityError("");
      try {
        const { data, error } = await client.from("activity_logs")
          .select("id,entity_table,entity_id,operation,old_data,new_data,created_at")
          .order("created_at", { ascending: false }).limit(200);
        if (error) {
          throw new Error(error.message);
        }
        if (active) setActivityLogs((data ?? []) as ActivityLogEntry[]);
      } catch (error) {
        if (active) {
          const detail = error instanceof Error ? ` (${error.message})` : "";
          setActivityError(`No se pudo cargar el historial. Aplica supabase/audit_log.sql en el proyecto Supabase.${detail}`);
        }
      } finally {
        if (active) setActivityLoading(false);
      }
    }
    void loadActivity(supabase);
    return () => { active = false; };
  }, [view, session]);

  useEffect(() => {
    const updateConnection = () => setOnline(navigator.onLine);
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, []);

  useEffect(() => {
    if (!session?.user || !supabase || !online) return;
    syncPendingTransactions();
  }, [session, online]);

  async function syncPendingTransactions() {
    if (!supabase || !session?.user) return;
    let pending: Record<string, unknown>[];
    try {
      pending = await getPendingTransactions();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudieron leer las operaciones pendientes.");
      return;
    }
    const userId = session.user.id;
    const ownPending = pending.filter(operation => {
      const payload = operation.payload;
      return typeof payload === "object" && payload !== null
        && "owner_id" in payload && payload.owner_id === userId;
    });
    setPendingCount(ownPending.length);
    for (const operation of ownPending) {
      const key = String(operation.idempotencyKey);
      const payload = operation.payload as Record<string, unknown>;
      try {
        const { error } = await supabase.from("transactions").upsert(payload, { onConflict: "owner_id,idempotency_key" });
        if (error) {
          setMessage(`No se pudo sincronizar un movimiento pendiente: ${error.message}`);
          return;
        }
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "No se pudo sincronizar un movimiento pendiente.");
        return;
      }
      try {
        await removePendingTransaction(key);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "No se pudo quitar el movimiento sincronizado de la cola local.");
        return;
      }
    }
    let remaining: Record<string, unknown>[];
    try {
      remaining = await getPendingTransactions();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo comprobar la cola de sincronización.");
      return;
    }
    const remainingForUser = remaining.filter(operation => {
      const payload = operation.payload;
      return typeof payload === "object" && payload !== null
        && "owner_id" in payload && payload.owner_id === userId;
    });
    setPendingCount(remainingForUser.length);
    if (ownPending.length > 0 && remainingForUser.length === 0) {
      setMessage("Operaciones pendientes sincronizadas.");
      await loadData();
    }
  }

  async function loadData() {
    if (!supabase || !session?.user) return;
    try {
      const [p, t, h, b, g, d, r] = await Promise.all([
        supabase.from("profiles").select("id,display_name,phone,address").eq("id", session.user.id).maybeSingle(),
        fetchAllTransactions(supabase),
        supabase.from("household_members").select("household:households(id,name,invite_code,created_by,members:household_members(user_id,role))").limit(1).maybeSingle(),
        supabase.from("budgets").select("*").order("month", { ascending: false }),
        supabase.from("savings_goals").select("*").order("created_at", { ascending: false }),
        supabase.from("debt_accounts").select("*").order("due_date", { ascending: true }),
        supabase.from("recurring_items").select("*").order("next_date", { ascending: true })
      ]);
      if (p.data) setProfile(p.data);
      setTransactions(t);
      setBudgets((b.data ?? []) as Budget[]);
      setGoals((g.data ?? []) as Goal[]);
      setDebts((d.data ?? []) as Debt[]);
      setRecurringItems((r.data ?? []) as RecurringItem[]);
      const relatedHousehold = h.data?.household;
      const currentHousehold = Array.isArray(relatedHousehold) ? relatedHousehold[0] ?? null : relatedHousehold ?? null;
      setHousehold(currentHousehold ? {
        id: currentHousehold.id,
        name: currentHousehold.name,
        invite_code: currentHousehold.invite_code,
        created_by: currentHousehold.created_by,
        members: currentHousehold.members ?? []
      } : null);
      if (p.error || h.error || b.error || g.error || d.error || r.error) {
        setMessage(p.error?.message || h.error?.message || b.error?.message || g.error?.message || d.error?.message || r.error?.message || "");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudieron cargar los datos de la cuenta.");
    }
  }

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const formData = new FormData(e.currentTarget);
    const display_name = String(formData.get("display_name") || "").trim();
    const phone = String(formData.get("phone") || "").trim();
    const address = String(formData.get("address") || "").trim();
    if (display_name.length < 2) {
      setMessage("El nombre debe tener al menos 2 caracteres.");
      return;
    }

    const { data, error } = await supabase.from("profiles")
      .update({ display_name, phone: phone || null, address: address || null })
      .eq("id", session.user.id)
      .select("id,display_name,phone,address")
      .single();
    if (error || !data) {
      setMessage(error?.message || "No se pudo guardar el perfil.");
      return;
    }
    setProfile(data);
    setMessage("Perfil actualizado.");
  }

  async function requestPasswordRecovery(email: string) {
    if (!supabase) {
      setMessage("Supabase no está configurado.");
      setAuthError(true);
      return;
    }
    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setMessage("Ingresá tu correo electrónico para recibir el enlace de recuperación.");
      setAuthError(true);
      return;
    }

    setRecoveryBusy(true);
    clearAuthMessage();
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: `${window.location.origin}/?reset-password=1`
      });
      if (error) {
        setMessage(formatAuthError(error.message));
        setAuthError(true);
      } else {
        setMessage("Si el correo está registrado, recibirás un enlace para restablecer la contraseña.");
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo solicitar la recuperación de contraseña.");
      setAuthError(true);
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function completePasswordRecovery(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase) return;
    if (newPassword.length < 8) {
      setMessage("La nueva contraseña debe tener al menos 8 caracteres.");
      setAuthError(true);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setMessage("Las contraseñas no coinciden.");
      setAuthError(true);
      return;
    }

    setRecoveryBusy(true);
    clearAuthMessage();
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        setMessage(error.message);
        setAuthError(true);
        return;
      }
      setPasswordRecoveryMode(false);
      setNewPassword("");
      setConfirmNewPassword("");
      window.history.replaceState(null, "", window.location.pathname);
      setMessage("Contraseña actualizada correctamente.");
      setView("profile");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo actualizar la contraseña.");
      setAuthError(true);
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function authenticate(e: FormEvent) {
    e.preventDefault();
    if (!supabase) {
      setMessage("Supabase no está configurado.");
      setAuthError(true);
      return;
    }
    if (authMode === "register" && !displayName.trim()) {
      setMessage("Ingresá tu nombre.");
      setAuthError(true);
      return;
    }
    if (authBusy) return;
    setAuthBusy(true);
    clearAuthMessage();
    try {
      if (authMode === "register") {
        const { data, error } = await supabase.auth.signUp({
          email: authEmail.trim(), password: authPassword,
          options: { data: { display_name: displayName.trim() } }
        });
        if (error) {
          setMessage(formatAuthError(error.message));
          setAuthError(true);
        } else if (data.session) {
          setMessage("Cuenta creada.");
        } else {
          setPendingConfirmationEmail(authEmail.trim().toLowerCase());
          setMessage("Cuenta creada. Revisa tu correo para confirmar la dirección antes de volver a registrarte.");
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: authEmail.trim(), password: authPassword });
        if (error) {
          setMessage(formatAuthError(error.message));
          setAuthError(true);
        }
      }
    } catch (error) {
      setMessage(formatAuthError(error instanceof Error ? error.message : "No se pudo completar la autenticación."));
      setAuthError(true);
    } finally {
      setAuthBusy(false);
    }
  }

  async function addTransaction(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const amount = Number(form.amount);
    if (!form.title.trim() || !Number.isFinite(amount) || amount <= 0) {
      setMessage("Ingresá una descripción y un valor mayor que cero."); return;
    }
    const sharedExpense = form.scope === "shared" && form.type === "expense";
    const householdMemberIds = (household?.members ?? []).map((member) => member.user_id);
    if (sharedExpense && (!household || !householdMemberIds.includes(form.paid_by))) {
      setMessage("Seleccioná quién pagó el gasto compartido.");
      return;
    }
    const fields = {
      title: form.title.trim(), amount, type: form.type, category: form.category,
      occurred_on: form.occurred_on, scope: form.scope,
      household_id: form.scope === "shared" ? household?.id : null,
      paid_by: sharedExpense ? form.paid_by : null,
    };
    if (editingTransaction) {
      if (!online) {
        setMessage("Conectate a internet para editar movimientos.");
        return;
      }
      const { data: updated, error } = await supabase.from("transactions").update(fields)
        .eq("id", editingTransaction.id).eq("owner_id", session.user.id).select("id").single();
      if (error || !updated) setMessage(error?.message || "No se pudo encontrar el movimiento para actualizarlo.");
      else {
        setShowForm(false);
        setEditingTransaction(null);
        setMessage("Movimiento actualizado.");
        await loadData();
      }
      return;
    }
    const key = crypto.randomUUID();
    const payload = { ...fields, owner_id: session.user.id, idempotency_key: key };
    if (!navigator.onLine) {
      try {
        await queueTransaction({ idempotencyKey: key, payload });
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "No se pudo guardar el movimiento en la cola offline.");
        return;
      }
      setPendingCount((count) => count + 1);
      setShowForm(false);
      setForm({ ...form, title: "", amount: "", paid_by: "" });
      setMessage("Movimiento guardado localmente. Pendiente de sincronización.");
      return;
    }
    const { error } = await supabase.from("transactions").upsert(payload, { onConflict: "owner_id,idempotency_key" });
    if (error) setMessage(error.message);
    else {
      setShowForm(false); setForm({ ...form, title: "", amount: "", paid_by: "" });
      setMessage("Movimiento guardado."); await loadData();
    }
  }

  function editTransaction(transaction: Tx) {
    setEditingTransaction(transaction);
    setForm({
      title: transaction.title,
      amount: String(transaction.amount),
      type: transaction.type,
      category: transaction.category,
      occurred_on: transaction.occurred_on,
      scope: transaction.scope,
      paid_by: transaction.paid_by ?? ""
    });
    setShowForm(true);
  }

  async function deleteTransaction(transaction: Tx) {
    if (!supabase || !session?.user || !online) {
      setMessage("Conectate a internet para eliminar movimientos.");
      return;
    }
    if (!window.confirm(`¿Eliminar el movimiento "${transaction.title}"? Esta acción no se puede deshacer.`)) return;
    const { data, error } = await supabase.from("transactions").delete()
      .eq("id", transaction.id).eq("owner_id", session.user.id).select("id").single();
    if (error || !data) setMessage(error?.message || "No se pudo encontrar el movimiento para eliminarlo.");
    else {
      setMessage("Movimiento eliminado.");
      await loadData();
    }
  }

  async function createHousehold(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const name = (e.target as any).householdName.value;
    const { data, error } = await supabase.rpc("create_household", { p_name: name });
    setMessage(error ? error.message : "Espacio compartido creado. Compartí el código con tu pareja.");
    if (data) await loadData();
  }

  async function saveHouseholdName(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user || !household) return;
    const name = householdName.trim();
    if (name.length < 2 || name.length > 80) {
      setMessage("El nombre del espacio debe tener entre 2 y 80 caracteres.");
      return;
    }

    try {
      const { data, error } = await supabase.from("households")
        .update({ name })
        .eq("id", household.id)
        .eq("created_by", session.user.id)
        .select("id")
        .maybeSingle();
      if (error || !data) {
        setMessage(error?.message || "No se pudo actualizar el espacio compartido.");
        return;
      }
      setEditingHousehold(false);
      setMessage("Nombre del espacio actualizado.");
      await loadData();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo actualizar el espacio compartido.");
    }
  }

  async function deleteHousehold() {
    if (!supabase || !session?.user || !household || !online) {
      setMessage("Conectate a internet para eliminar el espacio.");
      return;
    }
    if (!window.confirm("¿Eliminar este espacio compartido? Solo se eliminará si no tiene datos financieros compartidos.")) return;

    try {
      const { error } = await supabase.rpc("delete_empty_household", { p_household_id: household.id });
      if (error) {
        setMessage(error.message);
        return;
      }
      setHousehold(null);
      setEditingHousehold(false);
      setMessage("Espacio compartido eliminado.");
      await loadData();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo eliminar el espacio compartido.");
    }
  }

  async function joinHousehold(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const { error } = await supabase.rpc("join_household", { p_invite_code: inviteCode.trim().toUpperCase() });
    setMessage(error ? error.message : "Te uniste al espacio compartido.");
    if (!error) { setInviteCode(""); await loadData(); }
  }

  async function addBudget(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const formElement = e.currentTarget;
    const data = new FormData(formElement);
    const amount = Number(data.get("amount"));
    const category = String(data.get("category") || "").trim();
    if (!category || !Number.isFinite(amount) || amount < 0) {
      setMessage("Ingresá una categoría y un límite válido.");
      return;
    }
    const scope = String(data.get("scope") || "personal") as "personal" | "shared";
    const fields = {
      household_id: scope === "shared" ? household?.id : null,
      scope, category, amount,
      month: String(data.get("month"))
    };
    if (editingBudget) {
      const { data: updated, error } = await supabase.from("budgets").update(fields)
        .eq("id", editingBudget.id).eq("owner_id", session.user.id).select("id").single();
      if (error || !updated) {
        setMessage(error?.message || "No se pudo encontrar el presupuesto para actualizarlo.");
        return;
      }
      setMessage("Presupuesto actualizado.");
    } else {
      const { error } = await supabase.from("budgets").upsert({
      owner_id: session.user.id,
      ...fields
    }, { onConflict: "owner_id,household_id,scope,category,month" });
      if (error) {
        setMessage(error.message);
        return;
      }
      setMessage("Presupuesto guardado.");
    }
    formElement.reset();
    setEditingBudget(null);
    await loadData();
  }

  async function deleteBudget(budget: Budget) {
    if (!supabase || !session?.user || !online) {
      setMessage("Conectate a internet para eliminar presupuestos.");
      return;
    }
    if (!window.confirm(`¿Eliminar el presupuesto "${budget.category}" de ${budget.month}? Esta acción no se puede deshacer.`)) return;
    const { data, error } = await supabase.from("budgets").delete()
      .eq("id", budget.id).eq("owner_id", session.user.id).select("id").single();
    if (error || !data) setMessage(error?.message || "No se pudo encontrar el presupuesto para eliminarlo.");
    else { setMessage("Presupuesto eliminado."); await loadData(); }
  }

  async function saveRecurringItem(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    if (!online) {
      setMessage("Conectate a internet para guardar movimientos recurrentes.");
      return;
    }
    const formElement = e.currentTarget;
    const data = new FormData(formElement);
    const title = String(data.get("title") || "").trim();
    const amount = Number(data.get("amount"));
    const category = String(data.get("category") || "").trim();
    const nextDate = String(data.get("nextDate") || "");
    const typeValue = String(data.get("type") || "");
    const frequencyValue = String(data.get("frequency") || "");
    const scopeValue = String(data.get("scope") || "");
    if (!title || !category || !nextDate || !Number.isFinite(amount) || amount <= 0) {
      setMessage("Completa la descripción, categoría, fecha y un valor mayor que cero.");
      return;
    }
    if (typeValue !== "income" && typeValue !== "expense") {
      setMessage("Selecciona un tipo de movimiento válido.");
      return;
    }
    if (frequencyValue !== "weekly" && frequencyValue !== "monthly" && frequencyValue !== "yearly") {
      setMessage("Selecciona una frecuencia válida.");
      return;
    }
    if (scopeValue !== "personal" && scopeValue !== "shared") {
      setMessage("Selecciona un ámbito válido.");
      return;
    }
    if (scopeValue === "shared" && !household?.id) {
      setMessage("Primero crea o únete a un espacio compartido.");
      return;
    }
    const fields = {
      household_id: scopeValue === "shared" ? household?.id || null : null,
      scope: scopeValue,
      type: typeValue,
      title,
      amount,
      category,
      next_date: nextDate,
      frequency: frequencyValue,
      active: String(data.get("active")) === "true"
    };
    setRecurringSaveBusy(true);
    try {
      if (editingRecurring) {
        const { data: updated, error } = await supabase.from("recurring_items").update(fields)
          .eq("id", editingRecurring.id).eq("owner_id", session.user.id).select("id").single();
        if (error || !updated) {
          setMessage(error?.message || "No se pudo encontrar el movimiento recurrente para actualizarlo.");
          return;
        }
        setMessage("Movimiento recurrente actualizado.");
      } else {
        const { error } = await supabase.from("recurring_items").insert({
          owner_id: session.user.id,
          ...fields
        });
        if (error) {
          setMessage(error.message);
          return;
        }
        setMessage("Movimiento recurrente guardado.");
      }
      formElement.reset();
      setEditingRecurring(null);
      setRecurringType("expense");
      setRecurringCategory(expenseCategories[0]);
      await loadData();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo guardar el movimiento recurrente.");
    } finally {
      setRecurringSaveBusy(false);
    }
  }

  function editRecurringItem(item: RecurringItem) {
    setEditingRecurring(item);
    setRecurringType(item.type);
    setRecurringCategory(item.category);
  }

  async function deleteRecurringItem(item: RecurringItem) {
    if (!supabase || !session?.user || !online) {
      setMessage("Conectate a internet para eliminar movimientos recurrentes.");
      return;
    }
    if (!window.confirm(`¿Eliminar "${item.title}" de los movimientos recurrentes? Esta acción no se puede deshacer.`)) return;
    const { data, error } = await supabase.from("recurring_items").delete()
      .eq("id", item.id).eq("owner_id", session.user.id).select("id").single();
    if (error || !data) setMessage(error?.message || "No se pudo encontrar el movimiento recurrente para eliminarlo.");
    else {
      setMessage("Movimiento recurrente eliminado.");
      await loadData();
    }
  }

  async function recordRecurringItem(item: RecurringItem) {
    if (!supabase || !session?.user || !online || processingRecurringId) {
      if (!online) setMessage("Conectate a internet para registrar el movimiento recurrente.");
      return;
    }
    if (!item.active || item.next_date > localDateString()) {
      setMessage("Este movimiento recurrente todavía no está pendiente.");
      return;
    }
    if (item.owner_id !== session.user.id) {
      setMessage("Solo quien creó esta recurrencia puede registrarla.");
      return;
    }
    const paidBy = recurringPayers[item.id];
    if (item.scope === "shared" && item.type === "expense" &&
        !(household?.members ?? []).some((member) => member.user_id === paidBy)) {
      setMessage("Seleccioná quién pagó este gasto compartido.");
      return;
    }
    setProcessingRecurringId(item.id);
    try {
      const nextDate = nextRecurringDate(item.next_date, item.frequency);
      const occurrenceKey = await recurringOccurrenceKey(session.user.id, item.id, item.next_date);
      const { error: transactionError } = await supabase.from("transactions").upsert({
        owner_id: session.user.id,
        idempotency_key: occurrenceKey,
        title: item.title,
        amount: Number(item.amount),
        type: item.type,
        category: item.category,
        occurred_on: item.next_date,
        scope: item.scope,
        household_id: item.scope === "shared" ? item.household_id : null,
        paid_by: item.scope === "shared" && item.type === "expense" ? paidBy : null
      }, { onConflict: "owner_id,idempotency_key" });
      if (transactionError) {
        setMessage(transactionError.message);
        return;
      }
      const { data: updated, error: updateError } = await supabase.from("recurring_items")
        .update({ next_date: nextDate })
        .eq("id", item.id)
        .eq("owner_id", session.user.id)
        .eq("next_date", item.next_date)
        .select("id")
        .maybeSingle();
      if (updateError || !updated) {
        const detail = updateError ? ` Detalle: ${updateError.message}` : "";
        setMessage(`El movimiento quedó registrado, pero no se pudo avanzar su próxima fecha. Recarga antes de volver a intentarlo.${detail}`);
        await loadData();
        return;
      }
      setRecurringPayers(current => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      setMessage(`Movimiento registrado. Próxima fecha: ${new Date(`${nextDate}T12:00:00`).toLocaleDateString("es-CO")}.`);
      await loadData();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "No se pudo registrar el movimiento recurrente.");
    } finally {
      setProcessingRecurringId(null);
    }
  }

  async function addGoal(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const formElement = e.currentTarget;
    const data = new FormData(formElement);
    const targetAmount = Number(data.get("targetAmount"));
    const savedAmount = Number(data.get("savedAmount") || 0);
    const name = String(data.get("name") || "").trim();
    if (!name || !Number.isFinite(targetAmount) || targetAmount <= 0 || !Number.isFinite(savedAmount) || savedAmount < 0) {
      setMessage("Ingresá un nombre, una meta válida y un ahorro igual o mayor que cero.");
      return;
    }
    const scope = String(data.get("scope") || "personal") as "personal" | "shared";
    const fields = {
      household_id: scope === "shared" ? household?.id : null,
      scope, name, target_amount: targetAmount, saved_amount: savedAmount,
      target_date: String(data.get("targetDate") || "") || null
    };
    if (editingGoal) {
      const { data: updated, error } = await supabase.from("savings_goals").update(fields)
        .eq("id", editingGoal.id).eq("owner_id", session.user.id).select("id").single();
      if (error || !updated) {
        setMessage(error?.message || "No se pudo encontrar la meta para actualizarla.");
        return;
      }
      setMessage("Meta actualizada.");
    } else {
      const { error } = await supabase.from("savings_goals").insert({ owner_id: session.user.id, ...fields });
      if (error) {
        setMessage(error.message);
        return;
      }
      setMessage("Meta de ahorro creada.");
    }
    formElement.reset();
    setEditingGoal(null);
    await loadData();
  }

  async function deleteGoal(goal: Goal) {
    if (!supabase || !session?.user || !online) {
      setMessage("Conectate a internet para eliminar metas.");
      return;
    }
    if (!window.confirm(`¿Eliminar la meta "${goal.name}"? Esta acción no se puede deshacer.`)) return;
    const { data, error } = await supabase.from("savings_goals").delete()
      .eq("id", goal.id).eq("owner_id", session.user.id).select("id").single();
    if (error || !data) setMessage(error?.message || "No se pudo encontrar la meta para eliminarla.");
    else { setMessage("Meta eliminada."); await loadData(); }
  }

  async function addDebt(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!supabase || !session?.user) return;
    const formElement = e.currentTarget;
    const data = new FormData(formElement);
    const balance = Number(data.get("balance"));
    const originalAmount = Number(data.get("originalAmount") ?? balance);
    const creditor = String(data.get("creditor") || "").trim();
    if (!creditor || !Number.isFinite(balance) || balance < 0 || !Number.isFinite(originalAmount) || originalAmount < 0) {
      setMessage("Ingresá un acreedor y valores válidos para la deuda.");
      return;
    }
    const scope = String(data.get("scope") || "personal") as "personal" | "shared";
    const fields = {
      household_id: scope === "shared" ? household?.id : null,
      scope, creditor, balance,
      interest_rate: Number(data.get("interest") || 0),
      due_date: String(data.get("dueDate") || "") || null
    };
    if (editingDebt) {
      const { data: updated, error } = await supabase.from("debt_accounts").update({
        ...fields, original_amount: originalAmount
      }).eq("id", editingDebt.id).eq("owner_id", session.user.id).select("id").single();
      if (error || !updated) {
        setMessage(error?.message || "No se pudo encontrar la deuda para actualizarla.");
        return;
      }
      setMessage("Deuda actualizada.");
    } else {
      const { error } = await supabase.from("debt_accounts").insert({
        owner_id: session.user.id, original_amount: balance, ...fields
      });
      if (error) {
        setMessage(error.message);
        return;
      }
      setMessage("Deuda registrada.");
    }
    formElement.reset();
    setEditingDebt(null);
    await loadData();
  }

  async function deleteDebt(debt: Debt) {
    if (!supabase || !session?.user || !online) {
      setMessage("Conectate a internet para eliminar deudas.");
      return;
    }
    if (!window.confirm(`¿Eliminar la deuda "${debt.creditor}"? Esta acción no se puede deshacer.`)) return;
    const { data, error } = await supabase.from("debt_accounts").delete()
      .eq("id", debt.id).eq("owner_id", session.user.id).select("id").single();
    if (error || !data) setMessage(error?.message || "No se pudo encontrar la deuda para eliminarla.");
    else { setMessage("Deuda eliminada."); await loadData(); }
  }
  const filtered = useMemo(() => transactions.filter(t => scope === "all" || t.scope === scope), [transactions, scope]);
  const currentMonth = new Date().toISOString().slice(0, 7);
  const transactionCategories = useMemo(() => {
    const defaults = form.type === "income" ? incomeCategories : expenseCategories;
    const usedCategories = transactions.filter(t => t.type === form.type).map(t => t.category);
    const budgetedCategories = form.type === "expense" ? budgets.map(b => b.category) : [];
    const recurringCategories = recurringItems.filter(item => item.type === form.type).map(item => item.category);
    const categories = [...new Set([...defaults, ...usedCategories, ...budgetedCategories, ...recurringCategories])];
    return categories.includes(form.category) ? categories : [form.category, ...categories];
  }, [budgets, form.category, form.type, recurringItems, transactions]);
  const budgetCategories = useMemo(() => {
    const usedExpenseCategories = transactions.filter(t => t.type === "expense").map(t => t.category);
    const previouslyBudgetedCategories = budgets.map(b => b.category);
    const recurringExpenseCategories = recurringItems.filter(item => item.type === "expense").map(item => item.category);
    const categories = [...new Set([...expenseCategories, ...usedExpenseCategories, ...previouslyBudgetedCategories, ...recurringExpenseCategories])];
    return editingBudget && !categories.includes(editingBudget.category)
      ? [editingBudget.category, ...categories]
      : categories;
  }, [budgets, editingBudget, recurringItems, transactions]);
  const recurringCategoryOptions = useMemo(() => {
    const defaults = recurringType === "expense" ? expenseCategories : incomeCategories;
    const usedTransactionCategories = transactions.filter(item => item.type === recurringType).map(item => item.category);
    const usedRecurringCategories = recurringItems.filter(item => item.type === recurringType).map(item => item.category);
    const usedBudgetCategories = recurringType === "expense" ? budgets.map(item => item.category) : [];
    return [...new Set([...defaults, ...usedTransactionCategories, ...usedRecurringCategories, ...usedBudgetCategories])];
  }, [budgets, recurringItems, recurringType, transactions]);
  const monthly = filtered.filter(t => t.occurred_on.slice(0, 7) === currentMonth);
  const householdSharedExpenses = household
    ? transactions.filter(t => t.scope === "shared" && t.type === "expense" && t.household_id === household.id)
    : [];
  const currentMonthSharedExpenses = householdSharedExpenses.filter(t => t.occurred_on.slice(0, 7) === currentMonth);
  const currentMonthSharedExpenseShares = currentMonthSharedExpenses.reduce((totals, transaction) => {
    const shares = splitSharedExpense(Number(transaction.amount), transaction.paid_by, session?.user?.id);
    const amount = Number(transaction.amount);
    return {
      total: totals.total + amount,
      unassigned: totals.unassigned + (shares ? 0 : amount),
      paidByCurrentUser: totals.paidByCurrentUser + (transaction.paid_by === session?.user?.id ? amount : 0),
      currentUserShare: totals.currentUserShare + (shares?.currentUserShare ?? 0),
      otherMemberShare: totals.otherMemberShare + (shares?.otherMemberShare ?? 0)
    };
  }, { total: 0, unassigned: 0, paidByCurrentUser: 0, currentUserShare: 0, otherMemberShare: 0 });
  const sharedNetBalance = currentMonthSharedExpenseShares.paidByCurrentUser - currentMonthSharedExpenseShares.currentUserShare;
  const todayDate = localDateString();
  const visibleRecurringItems = recurringItems.filter(item => scope === "all" || item.scope === scope);
  const dueRecurringItems = visibleRecurringItems.filter(item =>
    item.active && item.owner_id === session?.user?.id && item.next_date <= todayDate
  );
  const income = monthly.filter(t => t.type === "income").reduce((s, t) => s + Number(t.amount), 0);
  const expenses = monthly.filter(t => t.type === "expense").reduce((s, t) => s + Number(t.amount), 0);
  const balance = income - expenses;

  const preview = new URLSearchParams(window.location.search).get("informe");
  if (preview) {
    const sample: Tx[] = preview === "vacio" ? [] : [
      { id: "1", owner_id: "sample", title: "Sueldo", amount: 3200000, type: "income", category: "Sueldo", occurred_on: "2026-12-01", scope: "personal" },
      { id: "2", owner_id: "sample", title: "Mercado", amount: 450000, type: "expense", category: "Alimentación", occurred_on: "2026-12-03", scope: "shared" },
      { id: "3", owner_id: "sample", title: "Bus", amount: 180000, type: "expense", category: "Transporte", occurred_on: "2026-12-04", scope: "personal" },
      { id: "4", owner_id: "sample", title: "Luz", amount: 90000, type: "expense", category: "Servicios", occurred_on: "2026-12-06", scope: "shared" },
      { id: "5", owner_id: "sample", title: "Cine", amount: 120000, type: "expense", category: "Entretenimiento", occurred_on: "2026-12-08", scope: "personal" },
    ];
    return <div className="preview-report"><Suspense fallback={<div className="panel report-panel">Cargando informe…</div>}><MonthlyReport transactions={sample} scope="all" /></Suspense></div>;
  }

  if (loading) return <div className="center-screen">Cargando Mi Finanzas…</div>;
  if (!isSupabaseConfigured && !devMode) return <SetupScreen onDevModeLogin={activateDevMode} />;
  if (passwordRecoveryMode) return <div className="auth-layout">
    <div className="auth-form-wrap">
      <form className="auth-form" onSubmit={completePasswordRecovery}>
        <span className="eyebrow">RECUPERACIÓN DE CUENTA</span>
        <h2>Crear contraseña nueva</h2>
        <p>Elegí una contraseña segura de al menos 8 caracteres.</p>
        <label>Nueva contraseña<input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={e => setNewPassword(e.target.value)} required/></label>
        <label>Confirmar contraseña<input type="password" autoComplete="new-password" minLength={8} value={confirmNewPassword} onChange={e => setConfirmNewPassword(e.target.value)} required/></label>
        {message && <div className={`notice${authError ? " error" : ""}`} role={authError ? "alert" : "status"}>{message}</div>}
        <button className="primary-btn auth-submit" disabled={recoveryBusy}>{recoveryBusy ? "Actualizando…" : "Actualizar contraseña"}</button>
      </form>
    </div>
  </div>;
  if (!session && devMode && devLoginRequested) return <AuthScreen mode={authMode} setMode={setAuthMode}
    email={authEmail} setEmail={setAuthEmail} password={authPassword} setPassword={setAuthPassword}
    name={displayName} setName={setDisplayName} onSubmit={authenticate} message={message} messageIsError={authError}
    authBusy={authBusy} clearMessage={clearAuthMessage} pendingConfirmationEmail={pendingConfirmationEmail}
    onDevModeLogin={activateDevMode} onRequestPasswordRecovery={requestPasswordRecovery} recoveryBusy={recoveryBusy} devLoginRequired />;
  if (!session && !devMode) return <AuthScreen mode={authMode} setMode={setAuthMode}
    email={authEmail} setEmail={setAuthEmail} password={authPassword} setPassword={setAuthPassword}
    name={displayName} setName={setDisplayName} onSubmit={authenticate} message={message} messageIsError={authError}
    authBusy={authBusy} clearMessage={clearAuthMessage} pendingConfirmationEmail={pendingConfirmationEmail}
    onDevModeLogin={activateDevMode} onRequestPasswordRecovery={requestPasswordRecovery} recoveryBusy={recoveryBusy} />;
  const canManage = Boolean(canWrite && online);

  return (
    <div className={`app-shell${sidebarExpanded ? " sidebar-expanded" : ""}`}>
      <aside className={`sidebar${mobileNav ? " open" : ""}${sidebarExpanded ? " expanded" : ""}`}
        onMouseEnter={() => setSidebarExpanded(true)}
        onMouseLeave={() => setSidebarExpanded(false)}
        onFocusCapture={() => setSidebarExpanded(true)}
        onBlurCapture={event => {
          const nextTarget = event.relatedTarget;
          if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) setSidebarExpanded(false);
        }}>
        <div className="brand"><div className="brand-mark"><Wallet size={21}/></div><span>mi<span className="brand-accent">finanzas</span></span></div>
        <div className="workspace-label">ESPACIO PERSONAL</div>
        <nav>
          <NavButton icon={<LayoutDashboard/>} label="Dashboard" active={view === "dashboard"} onClick={() => {setView("dashboard");setMobileNav(false)}}/>
          <NavButton icon={<Receipt/>} label="Movimientos" active={view === "transactions"} onClick={() => {setView("transactions");setMobileNav(false)}}/> 
          <NavButton icon={<PiggyBank/>} label="Presupuestos" active={view === "budgets"} onClick={() => {setView("budgets");setMobileNav(false)}}/>
          <NavButton icon={<TrendingUp/>} label="Metas de ahorro" active={view === "goals"} onClick={() => {setView("goals");setMobileNav(false)}}/> 
          <NavButton icon={<CalendarDays/>} label="Deudas" active={view === "debts"} onClick={() => {setView("debts");setMobileNav(false)}}/>
          <NavButton icon={<RefreshCw/>} label="Recurrentes" active={view === "recurring"} onClick={() => {setView("recurring");setMobileNav(false)}}/>
          <NavButton icon={<Users/>} label="Espacio compartido" active={view === "household"} onClick={() => {setView("household");setMobileNav(false)}}/>
          {session?.user && <NavButton icon={<History/>} label="Historial" active={view === "activity"} onClick={() => {setView("activity");setMobileNav(false)}}/>}
        </nav>
        <div className="sidebar-bottom">
          <div className="profile-menu-anchor" ref={profileMenuRef}>
            <div className="profile-mini">
              <button type="button" className="profile-identity" disabled={!session?.user}
                onClick={() => setProfileMenuOpen(open => !open)}
                aria-label="Abrir menú de perfil" aria-haspopup="menu" aria-expanded={profileMenuOpen} title="Menú de perfil">
                <div className="avatar">{(profile?.display_name || session?.user?.email || "U").slice(0,1).toUpperCase()}</div>
                <div className="profile-copy"><strong>{profile?.display_name || (devMode && !session ? "Acceso de demostración" : "Mi perfil")}</strong><span>{session?.user?.email || "Solo lectura"}</span></div>
              </button>
            {session?.user && sessionRemaining !== null && <button
              type="button"
              className={`session-timer${sessionWarning ? " warning" : ""}`}
              onClick={renewSessionTimer}
              title="Presiona para renovar la sesión por 10 minutos"
              aria-label={`Quedan ${formatCountdown(sessionRemaining)} de sesión. Presiona para renovar por 10 minutos.`}
            ><RefreshCw size={13}/>{formatCountdown(sessionRemaining)}</button>}
            </div>
            {profileMenuOpen && <div className="profile-popover" role="menu" aria-label="Menú de perfil">
              <button type="button" className="nav-button" role="menuitem" onClick={() => {
                setView("profile");
                setProfileMenuOpen(false);
                setMobileNav(false);
              }}><UserRound size={18}/><span>Mi perfil</span></button>
            </div>}
          </div>
          <div className="sidebar-quick-actions">
            <NavButton icon={<Settings/>} label="Ajustes" active={view === "settings"} onClick={() => {setView("settings");setMobileNav(false)}}/>
            <button type="button" className="nav-button theme-toggle" onClick={toggleColorMode}
              aria-label={isDarkTheme ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}
              title={isDarkTheme ? "Cambiar a modo claro" : "Cambiar a modo oscuro"}>
              {isDarkTheme ? <Sun size={18}/> : <Moon size={18}/>}
              <span>{isDarkTheme ? "Modo claro" : "Modo oscuro"}</span>
            </button>
          </div>
          {devMode
            ? <button className="nav-button" onClick={exitDevMode}><LogOut size={18}/><span>Salir del Modo Dev</span></button>
            : <button className="nav-button" onClick={() => {void signOut()}}><LogOut size={18}/><span>Cerrar sesión</span></button>}
        </div>
      </aside>
      {mobileNav && <button type="button" className="sidebar-backdrop" aria-label="Cerrar menú" onClick={() => setMobileNav(false)}/>}

      <main className="main-area">
        <header className="topbar">
          <button className="icon-btn mobile-menu" onClick={() => setMobileNav(true)}><Menu/></button>
          <div>
            <span className="eyebrow">CONTROL FINANCIERO PERSONAL</span>
            <h1>{view === "dashboard" ? "Resumen general" : view === "transactions" ? "Movimientos" : view === "budgets" ? "Presupuestos" : view === "goals" ? "Metas de ahorro" : view === "debts" ? "Deudas" : view === "recurring" ? "Movimientos recurrentes" : view === "activity" ? "Historial de actividad" : view === "profile" ? "Mi perfil" : view === "settings" ? "Configuración" : "Espacio compartido"}</h1>
            <small className={`sync-status ${devMode && !session ? "offline" : online ? "online" : "offline"}`}>
              {devMode && !session ? "Sin sesión Supabase" : online ? "Conectado" : "Sin conexión"}
              {session && pendingCount > 0 ? ` · ${pendingCount} pendiente${pendingCount === 1 ? "" : "s"}` : ""}
            </small>
          </div>
          {devMode && <span className="dev-mode-badge">MODO DEV</span>}
          {canWrite && !["activity", "profile", "household", "settings", "recurring"].includes(view) && <button className="primary-btn top-add" onClick={() => {setEditingTransaction(null);setForm({...form,title:"",amount:"",paid_by:""});setShowForm(true)}}><Plus size={17}/> Nuevo movimiento</button>}
        </header>

        {devMode && <div className="notice dev-mode-notice" role="status">
          <span>{canWrite ? "Modo Dev autenticado. Las operaciones siguen protegidas por los permisos de tu cuenta." : "Modo Dev de solo lectura: inicia sesión con una cuenta Supabase para habilitar cambios."}</span>
          {!canWrite && isSupabaseConfigured && <button className="dev-mode-login-link" onClick={() => {setAuthMode("login");setDevLoginRequested(true)}}>Iniciar sesión</button>}
        </div>}
        {message && <div className="notice" role="status">{message}<button onClick={() => setMessage("")}>×</button></div>}
        {sessionWarning && sessionRemaining !== null && <div className="notice session-timeout-warning" role="alert">
          <span>Tu sesión se cerrará automáticamente en {formatCountdown(sessionRemaining)}. Presiona el temporizador junto a tu perfil para renovarla.</span>
          <button type="button" onClick={renewSessionTimer}>Renovar</button>
        </div>}
        {dueRecurringItems.length > 0 && view !== "recurring" && <div className="notice recurring-reminder" role="status">
          <span>Hay {dueRecurringItems.length} movimiento{dueRecurringItems.length === 1 ? "" : "s"} recurrente{dueRecurringItems.length === 1 ? "" : "s"} pendiente{dueRecurringItems.length === 1 ? "" : "s"} por confirmar.</span>
          <button type="button" className="recurring-reminder-link" onClick={() => setView("recurring")}>Revisar</button>
        </div>}

        {view !== "household" && view !== "activity" && view !== "profile" && view !== "settings" && <div className="scope-tabs">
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
          <Suspense fallback={<div className="panel report-panel">Cargando informe…</div>}>
            <MonthlyReport transactions={monthly} scope={scope} />
          </Suspense>
          <section className="content-grid">
            <div className="panel transactions-panel">
              <div className="panel-heading"><div><span className="eyebrow">ACTIVIDAD RECIENTE</span><h2>Últimos movimientos</h2></div><button className="text-btn" onClick={() => setView("transactions")}>Ver todos</button></div>
              <TransactionList items={filtered.slice(0,6)} userId={session?.user?.id} canManage={canManage} onEdit={editTransaction} onDelete={deleteTransaction}/>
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
          <TransactionList items={filtered} userId={session?.user?.id} canManage={canManage} onEdit={editTransaction} onDelete={deleteTransaction}/>
        </section>}

        {view === "profile" && <section className="panel full-panel profile-panel">
          <div className="panel-heading"><div><span className="eyebrow">CUENTA PERSONAL</span><h2>Mi perfil</h2></div><UserRound className="section-icon"/></div>
          <details className="profile-details">
            <summary><span>Datos importantes</span><span className="muted">Nombre, teléfono y dirección</span></summary>
            <form className="mini-form profile-form" onSubmit={saveProfile}>
              <label>Nombre<input name="display_name" defaultValue={profile?.display_name || ""} maxLength={80} minLength={2} required/></label>
              <label><span><Phone size={14}/> Teléfono</span><input name="phone" type="tel" autoComplete="tel" defaultValue={profile?.phone || ""} maxLength={30} placeholder="Tu número de contacto"/></label>
              <label><span><MapPin size={14}/> Dirección</span><input name="address" autoComplete="street-address" defaultValue={profile?.address || ""} maxLength={160} placeholder="Dirección (opcional)"/></label>
              <label>Correo electrónico<input type="email" value={session?.user?.email || ""} readOnly/></label>
              <button className="primary-btn" type="submit">Guardar datos</button>
            </form>
          </details>
          <div className="profile-security">
            <div><h3>Seguridad</h3><p className="muted">Te enviaremos un enlace al correo de tu cuenta para crear una contraseña nueva.</p></div>
            <button type="button" className="secondary-btn" disabled={recoveryBusy}
              onClick={() => {void requestPasswordRecovery(session?.user?.email || "")}}>
              <KeyRound size={16}/>{recoveryBusy ? "Enviando…" : "Enviar enlace para cambiar contraseña"}
            </button>
          </div>
        </section>}

        {view === "settings" && <section className="panel full-panel settings-panel">
          <div className="panel-heading"><div><span className="eyebrow">PERSONALIZACIÓN</span><h2>Apariencia y temas</h2></div><Palette className="section-icon"/></div>
          <p className="muted">Elegí una paleta para Mi Finanzas. La preferencia queda guardada en este dispositivo.</p>
          <div className="theme-grid">
            {themeOptions.map(option => <button key={option.id} type="button"
              className={`theme-option${theme === option.id ? " selected" : ""}`}
              aria-pressed={theme === option.id}
              onClick={() => setTheme(option.id)}>
              <div className="theme-preview" data-theme={option.id} aria-hidden="true">
                <span className="theme-preview-sidebar"/>
                <span className="theme-preview-content">
                  <span className="theme-preview-heading"/>
                  <span className="theme-preview-card"/>
                  <span className="theme-preview-card short"/>
                </span>
              </div>
              <span className="theme-option-copy"><strong>{option.name}</strong><small>{option.description}</small></span>
              <span className="theme-option-check">{theme === option.id ? <Check size={16}/> : null}</span>
            </button>)}
          </div>
        </section>}

        {view === "household" && <section className="panel household-panel">
          <div className="panel-heading"><div><span className="eyebrow">FINANZAS EN EQUIPO</span><h2>Espacio compartido</h2></div><Users className="section-icon"/></div>
          <p className="muted">Creá un espacio para vos y tu pareja. Los movimientos compartidos serán visibles para los integrantes; los personales seguirán siendo privados.</p>
          {!canWrite ? <div className="empty-state"><strong>Vista de solo lectura</strong><span>Iniciá sesión para gestionar el espacio compartido.</span></div> : household ? <div className="invite-card">
            <h3 className="household-name">{household.name}</h3>
            <span className="eyebrow">CÓDIGO DE INVITACIÓN</span><div className="invite-code">{household.invite_code}</div>
            <button className="secondary-btn" onClick={() => {navigator.clipboard?.writeText(household.invite_code);setCopied(true);setTimeout(()=>setCopied(false),1600)}}>{copied ? <Check size={16}/> : <Copy size={16}/>} {copied ? "Copiado" : "Copiar código"}</button>
            <p>Enviá este código a tu pareja. Debe crear su propia cuenta y unirse desde esta misma sección.</p>
            {household.created_by === session?.user?.id && <div className="household-management">
              {editingHousehold ? <form className="mini-form" onSubmit={saveHouseholdName}>
                <label>Nombre del espacio<input value={householdName} onChange={e => setHouseholdName(e.target.value)} minLength={2} maxLength={80} required/></label>
                <div className="household-actions-row">
                  <button className="primary-btn" type="submit">Guardar nombre</button>
                  <button className="secondary-btn" type="button" onClick={() => setEditingHousehold(false)}>Cancelar</button>
                </div>
              </form> : <div className="household-actions-row">
                <button className="secondary-btn" type="button" onClick={() => {setHouseholdName(household.name);setEditingHousehold(true)}}><Pencil size={15}/> Editar espacio</button>
                <button className="secondary-btn danger-btn" type="button" onClick={() => {void deleteHousehold()}}><Trash2 size={15}/> Eliminar espacio</button>
              </div>}
            </div>}
          </div> : <div className="household-actions">
            <form onSubmit={createHousehold} className="mini-form"><h3>Crear espacio</h3><label>Nombre del espacio<input name="householdName" placeholder="Ej. Finanzas de casa" required/></label><button className="primary-btn">Crear espacio compartido</button></form>
            <form onSubmit={joinHousehold} className="mini-form"><h3>Unirme a un espacio</h3><label>Código de invitación<input value={inviteCode} onChange={e=>setInviteCode(e.target.value)} placeholder="Ingresá el código" required/></label><button className="secondary-btn">Unirme</button></form>
          </div>}
          {household && <>
            <div className="panel-heading shared-expenses-heading">
              <div><span className="eyebrow">REPARTO 50/50</span><h2>Gastos compartidos</h2></div>
              <button type="button" className="text-btn" onClick={() => {setScope("shared");setView("transactions")}}>Ver todos</button>
            </div>
            <p className="muted">El saldo se calcula con quién pagó, no con quién registró. Los gastos sin pagador asignado no se incluyen en el saldo.</p>
            <div className="shared-expense-summary">
              <div><small>Gasto compartido este mes</small><strong>{money(currentMonthSharedExpenseShares.total)}</strong></div>
              <div><small>Pagaste tú</small><strong>{money(currentMonthSharedExpenseShares.paidByCurrentUser)}</strong></div>
              <div><small>Tu parte asignada</small><strong>{money(currentMonthSharedExpenseShares.currentUserShare)}</strong></div>
              <div><small>{sharedNetBalance > 0 ? "Te deben" : sharedNetBalance < 0 ? "Debes" : "Saldo neto"}</small><strong>{money(Math.abs(sharedNetBalance))}</strong></div>
              {currentMonthSharedExpenseShares.unassigned > 0 && <div><small>Sin pagador asignado</small><strong>{money(currentMonthSharedExpenseShares.unassigned)}</strong></div>}
            </div>
            <TransactionList items={householdSharedExpenses.slice(0, 8)} userId={session?.user?.id} canManage={canManage} onEdit={editTransaction} onDelete={deleteTransaction}/>
          </>}
        </section>}

        {view === "activity" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">AUDITORÍA PERSONAL</span><h2>Actividad reciente</h2></div><History className="section-icon"/></div>
          <p className="muted">Aquí quedan registrados los cambios guardados en el sistema. Se muestran hasta 200 acciones de tu cuenta.</p>
          {activityLoading ? <div className="empty-state">Cargando historial…</div>
            : activityError ? <div className="notice error" role="alert">{activityError}</div>
            : !activityLogs.length ? <div className="empty-state"><History/><strong>Aún no hay actividad registrada</strong><span>Cuando crees, edites o elimines datos, aparecerán aquí.</span></div>
            : <ol className="activity-list">{activityLogs.map(entry => {
              const action = entry.operation === "INSERT" ? "Creó" : entry.operation === "UPDATE" ? "Modificó" : "Eliminó";
              const entity = activityEntityLabels[entry.entity_table] || "registro";
              const changes = activityChanges(entry);
              return <li className="activity-entry" key={entry.id}>
                <div className="activity-entry-marker"/>
                <div className="activity-entry-content">
                  <div className="activity-entry-heading"><strong>{action} · {entity}</strong><time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString("es-CO")}</time></div>
                  {changes.length > 0 && <ul className="activity-change-list">{changes.map(change =>
                    <li key={change.label}><span>{change.label}</span><strong>{change.value}</strong></li>
                  )}</ul>}
                </div>
              </li>;
            })}</ol>}
        </section>}

        {view === "recurring" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">RECORDATORIOS</span><h2>Movimientos recurrentes</h2></div><RefreshCw className="section-icon"/></div>
          <p className="muted">Programa gastos o ingresos y confirma cada movimiento cuando llegue su fecha. La siguiente fecha avanzará al confirmarlo.</p>
          {canWrite && <form key={editingRecurring?.id || "new-recurring"} className="mini-form inline-form" onSubmit={saveRecurringItem}>
            <label>Descripción<input name="title" defaultValue={editingRecurring?.title || ""} placeholder="Arriendo, internet..." required /></label>
            <label>Tipo<select name="type" value={recurringType} onChange={event => {
              const nextType = event.target.value;
              if (nextType === "income" || nextType === "expense") {
                setRecurringType(nextType);
                setRecurringCategory(nextType === "expense" ? expenseCategories[0] : incomeCategories[0]);
              }
            }}><option value="expense">Gasto</option><option value="income">Ingreso</option></select></label>
            <label>Valor COP<input name="amount" type="number" min="1" step="1" defaultValue={editingRecurring?.amount ?? ""} required /></label>
            <label>Categoría<select name="category" value={recurringCategory} onChange={event => setRecurringCategory(event.target.value)} required>
              {recurringCategoryOptions.map(category => <option key={category} value={category}>{category}</option>)}
            </select></label>
            <label>Próxima fecha<input name="nextDate" type="date" defaultValue={editingRecurring?.next_date || todayDate} required /></label>
            <label>Frecuencia<select name="frequency" defaultValue={editingRecurring?.frequency || "monthly"}>
              <option value="weekly">Semanal</option><option value="monthly">Mensual</option><option value="yearly">Anual</option>
            </select></label>
            <label>Ámbito<select name="scope" defaultValue={editingRecurring?.scope || "personal"}>
              <option value="personal">Personal</option><option value="shared" disabled={!household}>Compartido</option>
            </select></label>
            <label>Estado<select name="active" defaultValue={editingRecurring?.active === false ? "false" : "true"}>
              <option value="true">Activo</option><option value="false">Pausado</option>
            </select></label>
            <button className="primary-btn" disabled={recurringSaveBusy}>{recurringSaveBusy ? "Guardando…" : editingRecurring ? "Guardar cambios" : "Crear recordatorio"}</button>
            {editingRecurring && <button type="button" className="secondary-btn" disabled={recurringSaveBusy} onClick={() => {
              setEditingRecurring(null);
              setRecurringType("expense");
              setRecurringCategory(expenseCategories[0]);
            }}>Cancelar edición</button>}
          </form>}
          {!visibleRecurringItems.length ? <div className="empty-state"><RefreshCw/><strong>No hay movimientos recurrentes</strong><span>Configura arriendo, servicios, suscripciones u otros movimientos frecuentes.</span></div> :
            <div className="card-grid">{visibleRecurringItems.map(item => {
              const due = item.active && item.next_date <= todayDate;
              const isOwner = item.owner_id === session?.user?.id;
              const dateStatus = due ? item.next_date === todayDate ? "Vence hoy" : "Vencido desde" : "Próxima fecha";
              return <article className="metric-card" key={item.id}>
                <div className="card-top"><strong>{item.title}</strong><span>{item.scope === "shared" ? "Compartido" : "Personal"}</span></div>
                <strong>{money(Number(item.amount))}</strong>
                <small>{item.type === "expense" ? "Gasto" : "Ingreso"} · {item.category} · {recurringFrequencyLabels[item.frequency]}</small>
                <small className={due ? "recurring-due" : "muted"}>
                  {item.active ? `${dateStatus}: ${new Date(`${item.next_date}T12:00:00`).toLocaleDateString("es-CO")}` : "Pausado"}
                </small>
                {due && isOwner && canWrite && item.scope === "shared" && item.type === "expense" && <label>¿Quién pagó esta ocurrencia?<select className="shared-payer-select" value={recurringPayers[item.id] || ""} onChange={event => setRecurringPayers({...recurringPayers,[item.id]:event.target.value})}><option value="">Selecciona un integrante</option>{(household?.members ?? []).map(member=><option key={member.user_id} value={member.user_id}>{householdMemberLabel(member.user_id,session?.user?.id)}</option>)}</select></label>}
                {due && isOwner && canWrite && <button type="button" className="primary-btn" disabled={!online || processingRecurringId !== null} onClick={() => {void recordRecurringItem(item)}}>
                  {processingRecurringId === item.id ? "Registrando…" : item.type === "expense" ? "Confirmar pago" : "Confirmar ingreso"}
                </button>}
                {due && !isOwner && <small>Solo quien creó esta recurrencia puede confirmarla.</small>}
                {canManage && isOwner && processingRecurringId !== item.id && <RecordActions onEdit={() => editRecurringItem(item)} onDelete={() => {void deleteRecurringItem(item)}}/>}
              </article>;
            })}</div>}
        </section>}

        {view === "budgets" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">PLAN MENSUAL</span><h2>Presupuestos</h2></div></div>
          {canWrite && <form key={editingBudget?.id || "new-budget"} className="mini-form inline-form" onSubmit={addBudget}>
            <label>Categoría<select name="category" defaultValue={editingBudget?.category || ""} required>
              <option value="" disabled>Selecciona una categoría</option>
              {budgetCategories.map(category => <option key={category} value={category}>{category}</option>)}
            </select></label>
            <label>Mes<input name="month" type="month" defaultValue={editingBudget?.month || currentMonth} required /></label>
            <label>Límite COP<input name="amount" type="number" min="0" step="1" defaultValue={editingBudget?.amount ?? ""} required /></label>
            <label>Ámbito<select name="scope" defaultValue={editingBudget?.scope || "personal"}><option value="personal">Personal</option><option value="shared" disabled={!household}>Compartido</option></select></label>
            <button className="primary-btn">{editingBudget ? "Guardar cambios" : "Guardar presupuesto"}</button>
            {editingBudget && <button type="button" className="secondary-btn" onClick={() => setEditingBudget(null)}>Cancelar edición</button>}
          </form>}
          {!budgets.length ? <div className="empty-state"><PiggyBank/><strong>Aún no hay presupuestos</strong><span>Creá límites mensuales por categoría.</span></div> :
          <div className="card-grid">{budgets.filter(b => scope === "all" || b.scope === scope).map(b => {
            const budgetAmount = Number(b.amount);
            const spent = transactions.filter(t =>
              t.type === "expense" &&
              t.category === b.category &&
              t.occurred_on.slice(0, 7) === b.month &&
              t.scope === b.scope &&
              (b.scope !== "shared" || (b.household_id != null && t.household_id === b.household_id))
            ).reduce((sum, t) => sum + Number(t.amount), 0);
            const percent = budgetAmount > 0 ? spent / budgetAmount * 100 : 0;
            const progressPercent = budgetAmount > 0 ? Math.min(100, percent) : spent > 0 ? 100 : 0;
            const exceeded = spent > budgetAmount;
            const reachedLimit = budgetAmount > 0 && spent === budgetAmount;
            const approachingLimit = budgetAmount > 0 && !exceeded && !reachedLimit && percent >= 80;
            const statusClass = exceeded || reachedLimit ? "exceeded" : approachingLimit ? "warning" : "";
            const remaining = Math.max(0, budgetAmount - spent);
            const statusText = exceeded
              ? `Límite superado por ${money(spent - budgetAmount)}`
              : reachedLimit
                ? "Límite alcanzado; no queda saldo disponible."
                : approachingLimit
                  ? `Cerca del límite; quedan ${money(remaining)}`
                  : `Disponible: ${money(remaining)}`;
            return <article className="metric-card" key={b.id}>
              <div className="card-top"><strong>{b.category}</strong><span>{b.month}</span></div>
              <strong>{money(budgetAmount)}</strong>
              <div className="progress-line budget-progress"><span className={statusClass} style={{width: `${progressPercent}%`}} /></div>
              <small>{money(spent)} utilizado · {budgetAmount > 0 ? `${Math.round(percent)}%` : "—"}</small>
              <small className={`budget-status${statusClass ? ` ${statusClass}` : ""}`} role={statusClass ? "status" : undefined}>{statusText}</small>
              {canManage && b.owner_id === session?.user?.id && <RecordActions onEdit={() => setEditingBudget(b)} onDelete={() => deleteBudget(b)}/>}
            </article>;
          })}</div>}
        </section>}

        {view === "goals" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">AHORROS</span><h2>Metas</h2></div></div>
          {canWrite && <form key={editingGoal?.id || "new-goal"} className="mini-form inline-form" onSubmit={addGoal}>
            <label>Nombre<input name="name" defaultValue={editingGoal?.name || ""} placeholder="Viaje, emergencia..." required /></label>
            <label>Meta COP<input name="targetAmount" type="number" min="1" step="1" defaultValue={editingGoal?.target_amount ?? ""} required /></label>
            <label>Ahorrado COP<input name="savedAmount" type="number" min="0" step="1" defaultValue={editingGoal?.saved_amount ?? 0} required /></label>
            <label>Fecha objetivo<input name="targetDate" type="date" defaultValue={editingGoal?.target_date || ""} /></label>
            <label>Ámbito<select name="scope" defaultValue={editingGoal?.scope || "personal"}><option value="personal">Personal</option><option value="shared" disabled={!household}>Compartida</option></select></label>
            <button className="primary-btn">{editingGoal ? "Guardar cambios" : "Crear meta"}</button>
            {editingGoal && <button type="button" className="secondary-btn" onClick={() => setEditingGoal(null)}>Cancelar edición</button>}
          </form>}
          {!goals.length ? <div className="empty-state"><TrendingUp/><strong>Aún no tienes metas</strong><span>Define un objetivo y registra cuánto llevas ahorrado.</span></div> :
          <div className="card-grid">{goals.filter(g => scope === "all" || g.scope === scope).map(g => {
            const percent = Math.min(100, Number(g.saved_amount) / Number(g.target_amount) * 100);
            return <article className="metric-card" key={g.id}><div className="card-top"><strong>{g.name}</strong><span>{g.scope === "shared" ? "Compartida" : "Personal"}</span></div><strong>{money(Number(g.saved_amount))}</strong><small>de {money(Number(g.target_amount))}</small><div className="progress-line"><span style={{width:`${percent}%`}} /></div><small>{Math.round(percent)}% completado</small>{canManage && g.owner_id === session?.user?.id && <RecordActions onEdit={() => setEditingGoal(g)} onDelete={() => deleteGoal(g)}/>}</article>;
          })}</div>}
        </section>}

        {view === "debts" && <section className="panel full-panel">
          <div className="panel-heading"><div><span className="eyebrow">OBLIGACIONES</span><h2>Deudas</h2></div></div>
          {canWrite && <form key={editingDebt?.id || "new-debt"} className="mini-form inline-form" onSubmit={addDebt}>
            <label>Acreedor<input name="creditor" defaultValue={editingDebt?.creditor || ""} placeholder="Banco, persona..." required /></label>
            <label>Saldo COP<input name="balance" type="number" min="0" step="1" defaultValue={editingDebt?.balance ?? ""} required /></label>
            {editingDebt && <label>Valor original COP<input name="originalAmount" type="number" min="0" step="1" defaultValue={editingDebt.original_amount} required /></label>}
            <label>Interés %<input name="interest" type="number" min="0" step="0.001" defaultValue={editingDebt?.interest_rate ?? 0} /></label>
            <label>Vencimiento<input name="dueDate" type="date" defaultValue={editingDebt?.due_date || ""} /></label>
            <label>Ámbito<select name="scope" defaultValue={editingDebt?.scope || "personal"}><option value="personal">Personal</option><option value="shared" disabled={!household}>Compartida</option></select></label>
            <button className="primary-btn">{editingDebt ? "Guardar cambios" : "Registrar deuda"}</button>
            {editingDebt && <button type="button" className="secondary-btn" onClick={() => setEditingDebt(null)}>Cancelar edición</button>}
          </form>}
          {!debts.length ? <div className="empty-state"><CalendarDays/><strong>No hay deudas registradas</strong><span>Agrega acreedores y fechas de vencimiento.</span></div> :
          <div className="card-grid">{debts.filter(d => scope === "all" || d.scope === scope).map(d => <article className="metric-card" key={d.id}><div className="card-top"><strong>{d.creditor}</strong><span>{d.scope === "shared" ? "Compartida" : "Personal"}</span></div><strong>{money(Number(d.balance))}</strong><small>Original: {money(Number(d.original_amount))}</small><small>Interés: {d.interest_rate ?? 0}% · Vence: {d.due_date ? new Date(d.due_date+"T12:00:00").toLocaleDateString("es-CO") : "Sin fecha"}</small>{canManage && d.owner_id === session?.user?.id && <RecordActions onEdit={() => setEditingDebt(d)} onDelete={() => deleteDebt(d)}/>}</article>)}</div>}
        </section>}

      </main>

      {showForm && <div className="modal-backdrop" onMouseDown={e => {if(e.target === e.currentTarget)setShowForm(false)}}>
        <form className="modal" onSubmit={addTransaction}>
          <div className="modal-heading"><div><span className="eyebrow">{editingTransaction ? "EDITAR REGISTRO" : "NUEVO REGISTRO"}</span><h2>{editingTransaction ? "Editar movimiento" : "Agregar movimiento"}</h2></div><button type="button" className="icon-btn" onClick={() => {setShowForm(false);setEditingTransaction(null)}}><X/></button></div>
          <div className="type-switch"><button type="button" className={form.type==="expense"?"active expense":""} onClick={()=>setForm({...form,type:"expense"})}>Gasto</button><button type="button" className={form.type==="income"?"active income":""} onClick={()=>setForm({...form,type:"income"})}>Ingreso</button></div>
          <label>Descripción<input value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="Ej. Mercado, sueldo, transporte" required/></label>
          <label>Valor en pesos colombianos<input type="number" min="1" step="1" value={form.amount} onChange={e=>setForm({...form,amount:e.target.value})} placeholder="0" required/></label>
          <div className="form-row"><label>Categoría<select value={form.category} onChange={e=>setForm({...form,category:e.target.value})}>{transactionCategories.map(c=><option key={c}>{c}</option>)}</select></label><label>Fecha<input type="date" value={form.occurred_on} onChange={e=>setForm({...form,occurred_on:e.target.value})} required/></label></div>
          <label>Tipo de movimiento<select value={form.scope} onChange={e=>setForm({...form,scope:e.target.value as any})}><option value="personal">Personal — privado</option><option value="shared" disabled={!household}>Compartido — visible para el hogar</option></select></label>
          {form.scope === "shared" && form.type === "expense" && household && <label>¿Quién pagó?<select value={form.paid_by} onChange={e=>setForm({...form,paid_by:e.target.value})} required><option value="">Selecciona un integrante</option>{household.members?.map(member=><option key={member.user_id} value={member.user_id}>{householdMemberLabel(member.user_id,session?.user?.id)}</option>)}</select></label>}
          {!household && <small className="field-hint">Primero creá o uníte a un espacio compartido para registrar gastos del hogar.</small>}
          <button className="primary-btn submit-btn">{editingTransaction ? <Check size={17}/> : <Plus size={17}/>} {editingTransaction ? "Guardar cambios" : "Guardar movimiento"}</button>
        </form>
      </div>}
    </div>
  );
}

function NavButton({icon,label,active,onClick}:any){return <button className={`nav-button ${active?"active":""}`} onClick={onClick} title={label} aria-label={label}>{icon}<span>{label}</span></button>}
function SummaryCard({title,amount,icon,tone,note}:any){return <div className="summary-card"><div className="card-top"><span>{title}</span><div className={`metric-icon ${tone}`}>{icon}</div></div><strong>{amount}</strong><small>{note}</small></div>}
function TransactionList({items,userId,canManage,onEdit,onDelete}:{
  items:Tx[];
  userId?:string;
  canManage:boolean;
  onEdit:(transaction:Tx)=>void;
  onDelete:(transaction:Tx)=>void;
}) {
  if (!items.length) return <div className="empty-state"><div className="empty-icon"><Receipt/></div><strong>Aún no hay movimientos</strong><span>Cuando registres ingresos o gastos, aparecerán aquí.</span></div>;
  return <div className="transaction-list">{items.map(transaction => {
    const sharedExpense = transaction.scope === "shared" && transaction.type === "expense";
    const recordedByCurrentUser = transaction.owner_id === userId;
    const registrantLabel = transaction.scope === "personal" || recordedByCurrentUser ? "Tú" : "Otro integrante";
    const shares = sharedExpense
      ? splitSharedExpense(Number(transaction.amount), transaction.paid_by, userId)
      : null;
    return <div className="transaction-row" key={transaction.id}>
      <div className={`transaction-icon ${transaction.type}`}>{transaction.type === "income" ? <ArrowDownLeft/> : <ArrowUpRight/>}</div>
      <div className="transaction-info">
        <strong>{transaction.title}</strong>
        <span>{transaction.category} · {new Date(`${transaction.occurred_on}T12:00:00`).toLocaleDateString("es-CO")} · {transaction.scope === "shared" ? "Compartido" : "Personal"}</span>
        <span className="shared-expense-detail">Registró: {registrantLabel}</span>
        {sharedExpense && <span className="shared-expense-detail">Pagó: {householdMemberLabel(transaction.paid_by, userId)}</span>}
        {shares && <span className="shared-expense-detail">Tu parte: {money(shares.currentUserShare)} · Parte del otro integrante: {money(shares.otherMemberShare)}</span>}
      </div>
      <strong className={`transaction-amount ${transaction.type}`}>{transaction.type === "income" ? "+" : "−"}{money(Number(transaction.amount))}</strong>
      {canManage && transaction.owner_id === userId && <RecordActions onEdit={() => onEdit(transaction)} onDelete={() => onDelete(transaction)}/>}
    </div>;
  })}</div>;
}
function RecordActions({onEdit,onDelete}: {onEdit:()=>void;onDelete:()=>void}) {
  return <div className="record-actions">
    <button type="button" className="record-action" aria-label="Editar" title="Editar" onClick={onEdit}><Pencil size={15}/></button>
    <button type="button" className="record-action danger" aria-label="Eliminar" title="Eliminar" onClick={onDelete}><Trash2 size={15}/></button>
  </div>;
}
function DevModeAccess({ onActivate }: { onActivate: () => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== devPassword) {
      setError("Contraseña de desarrollador incorrecta");
      return;
    }
    onActivate();
    setOpen(false);
    setPassword("");
    setError("");
  }

  return <>
    <button className="dev-mode-launcher" type="button" title="Modo Dev" aria-label="Modo Dev" onClick={() => setOpen(true)}>
      <Eye size={17}/>
    </button>
    {open && <div className="modal-backdrop dev-mode-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
      <form className="modal dev-mode-modal" onSubmit={submit}>
        <div className="modal-heading">
          <div><span className="eyebrow">ACCESO DE DESARROLLADOR</span><h2>Modo Dev</h2></div>
          <button type="button" className="icon-btn" aria-label="Cerrar" onClick={() => setOpen(false)}><X/></button>
        </div>
        <label htmlFor="dev-password">Contraseña</label>
        <div className="dev-password-field">
          <input id="dev-password" type={showPassword ? "text" : "password"} value={password}
            onChange={e => { setPassword(e.target.value); setError(""); }} autoComplete="current-password" required/>
          <button type="button" className="dev-password-toggle" aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
            onClick={() => setShowPassword(value => !value)}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button>
        </div>
        {error && <p className="dev-mode-error" role="alert">{error}</p>}
        <button className="primary-btn submit-btn" type="submit">Ingresar</button>
      </form>
    </div>}
  </>;
}

function AuthScreen({mode,setMode,email,setEmail,password,setPassword,name,setName,onSubmit,message,messageIsError,authBusy,clearMessage,pendingConfirmationEmail,onDevModeLogin,onRequestPasswordRecovery,recoveryBusy,devLoginRequired}:any) {
  const [showPassword, setShowPassword] = useState(false);
  const waitingForConfirmation = mode === "register"
    && pendingConfirmationEmail === email.trim().toLowerCase();

  return <div className="auth-layout">
    <div className="auth-decoration">
      <div className="brand light"><div className="brand-mark"><Wallet/></div><span>mi<span className="brand-accent">finanzas</span></span></div>
      <div className="auth-hero">
        <span className="eyebrow">TUS FINANZAS, BAJO CONTROL</span>
        <h1>Entendé tu dinero.<br/><em>Decidí mejor.</em></h1>
        <p>Un solo lugar para organizar tus ingresos, gastos y metas personales o compartidas.</p>
        <div className="auth-points"><span><UserRound/> Perfiles independientes</span><span><Users/> Finanzas compartidas</span><span><CalendarDays/> Historial organizado</span></div>
      </div>
      <div className="auth-foot">MI FINANZAS · CONTROL PERSONAL</div>
    </div>
    <div className="auth-form-wrap">
      <form className="auth-form" onSubmit={onSubmit}>
        <span className="eyebrow">{devLoginRequired ? "MODO DEV · AUTENTICACIÓN" : mode==="login"?"BIENVENIDO DE NUEVO":"EMPEZÁ A ORGANIZARTE"}</span>
        <h2>{mode==="login"?"Iniciar sesión":"Crear tu cuenta"}</h2>
        <p>{devLoginRequired ? "Crea una cuenta o inicia sesión con Supabase; Modo Dev respetará los permisos de esa cuenta." : mode==="login"?"Ingresá para consultar tus finanzas.":"Creá tu cuenta personal para empezar."}</p>
        {mode==="register"&&<label>Nombre<input value={name} onChange={e=>{setName(e.target.value);clearMessage();}} placeholder="Tu nombre" required/></label>}
        <label>Correo electrónico<input type="email" value={email} onChange={e=>{setEmail(e.target.value);clearMessage();}} placeholder="correo@ejemplo.com" required/></label>
        <label>Contraseña
          <div className="auth-password-field">
            <input type={showPassword ? "text" : "password"} minLength={mode==="register" ? 8 : undefined} autoComplete={mode==="register" ? "new-password" : "current-password"} value={password} onChange={e=>{setPassword(e.target.value);clearMessage();}} placeholder={mode==="register" ? "Mínimo 8 caracteres" : "Contraseña"} required/>
            <button type="button" className="auth-password-toggle" aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"} title={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"} onClick={()=>setShowPassword(value=>!value)}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button>
          </div>
        </label>
        {mode === "login" && <button className="auth-forgot" type="button" disabled={recoveryBusy}
          onClick={() => {void onRequestPasswordRecovery(email)}}>
          {recoveryBusy ? "Enviando enlace…" : "¿Olvidaste tu contraseña?"}
        </button>}
        {message&&<div className={`notice${messageIsError ? " error" : ""}`} role={messageIsError ? "alert" : "status"}>{message}</div>}
        <button className="primary-btn auth-submit" disabled={authBusy || waitingForConfirmation}>{authBusy ? "Procesando…" : waitingForConfirmation ? "Revisa tu correo" : mode==="login"?"Entrar":"Crear cuenta"}</button>
        <div className="auth-toggle">{mode==="login"?"¿Todavía no tenés cuenta?":"¿Ya tenés cuenta?"} <button type="button" disabled={authBusy} onClick={()=>{clearMessage();setMode(mode==="login"?"register":"login");}}>{mode==="login"?"Registrate":"Iniciá sesión"}</button></div>
      </form>
    </div>
    {!devLoginRequired && <DevModeAccess onActivate={onDevModeLogin}/>}
  </div>;
}
function SetupScreen({onDevModeLogin}: {onDevModeLogin: () => void}){return <div className="setup-screen"><div className="setup-card"><div className="brand"><div className="brand-mark"><Wallet/></div><span>mi<span className="brand-accent">finanzas</span></span></div><h1>Conectemos tu base de datos</h1><p>La URL o la clave de Supabase todavía tienen valores de ejemplo. Reemplazalos por los datos reales del proyecto para habilitar el inicio de sesión y la creación de cuentas.</p><ol><li>Creá un proyecto en Supabase.</li><li>Ejecutá el archivo <code>supabase/schema.sql</code> en SQL Editor.</li><li>En <code>.env</code>, completá <code>VITE_SUPABASE_URL</code> y <code>VITE_SUPABASE_ANON_KEY</code> con Project URL y la clave pública anon o publishable.</li><li>Reiniciá el servidor con <code>npm run dev</code>.</li></ol><p className="muted">No pongás nunca la clave service_role en el frontend.</p></div><DevModeAccess onActivate={onDevModeLogin}/></div>}
