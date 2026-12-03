import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type ReportTx = {
  amount: number;
  type: "income" | "expense";
  category: string;
};

type Scope = "all" | "personal" | "shared";

const money = (n: number) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(n);

const compact = (n: number) =>
  new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 }).format(n);

const CATEGORY_COLORS = ["#f18b83", "#e0b15a", "#7eb6e0", "#69d69a", "#c4a1e0", "#f0a07a", "#8fd0c4", "#d48b9a"];

const tooltipStyle = {
  background: "#18221c",
  border: "1px solid #2b3930",
  borderRadius: 8,
  fontSize: 12,
  color: "#edf4ef",
};

export function MonthlyReport({ transactions, scope }: { transactions: ReportTx[]; scope: Scope }) {
  const monthLabel = new Date().toLocaleDateString("es-CO", { month: "long", year: "numeric" });
  const income = transactions.filter((t) => t.type === "income").reduce((sum, t) => sum + Number(t.amount), 0);
  const expenses = transactions.filter((t) => t.type === "expense").reduce((sum, t) => sum + Number(t.amount), 0);
  const balance = income - expenses;

  const categories = Object.values(
    transactions
      .filter((t) => t.type === "expense")
      .reduce<Record<string, { name: string; value: number }>>((groups, t) => {
        const name = t.category || "Otros";
        groups[name] = groups[name] ?? { name, value: 0 };
        groups[name].value += Number(t.amount);
        return groups;
      }, {})
  ).sort((a, b) => b.value - a.value);

  const comparison = [
    { name: "Ingresos", value: income, fill: "#69d69a" },
    { name: "Gastos", value: expenses, fill: "#f18b83" },
  ];

  const top = categories[0];
  const expenseShare = income > 0 ? Math.round((expenses / income) * 100) : null;
  const scopeLabel = scope === "personal" ? "personales" : scope === "shared" ? "compartidos" : "de todos los ámbitos";
  const movementLabel = transactions.length === 1 ? "movimiento" : "movimientos";

  const summary = !transactions.length
    ? ""
    : [
        `En ${monthLabel} hay ${transactions.length} ${movementLabel} ${scopeLabel}.`,
        top ? `El mayor gasto fue ${top.name}, con ${money(top.value)}.` : "No hay gastos registrados en esta vista.",
        expenseShare !== null
          ? `Los gastos representan el ${expenseShare}% de los ingresos.`
          : expenses > 0
            ? "Hay gastos y ningún ingreso en esta vista."
            : "Este mes solo hay ingresos en esta vista.",
        balance >= 0
          ? `El balance del mes es ${money(balance)}.`
          : `Los gastos superan los ingresos en ${money(Math.abs(balance))}.`,
      ].join(" ");

  return (
    <section className="panel report-panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">INFORME MENSUAL</span>
          <h2>{monthLabel}</h2>
        </div>
        <span className="count-pill">{transactions.length} {movementLabel}</span>
      </div>

      {!transactions.length ? (
        <div className="empty-state">
          <strong>Sin datos para este mes</strong>
          <span>Cuando registres ingresos o gastos de {monthLabel}, el informe y los gráficos aparecerán aquí.</span>
        </div>
      ) : (
        <>
          <p className="report-summary">{summary}</p>
          <div className="report-grid">
            <div className="chart-card">
              <h3>Ingresos y gastos</h3>
              <div className="chart-box">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={comparison} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <XAxis dataKey="name" tick={{ fill: "#91a097", fontSize: 12 }} axisLine={false} tickLine={false} />
                    <YAxis tickFormatter={compact} tick={{ fill: "#91a097", fontSize: 11 }} axisLine={false} tickLine={false} width={48} />
                    <Tooltip
                      formatter={(value) => money(Number(value))}
                      cursor={{ fill: "#ffffff10" }}
                      contentStyle={tooltipStyle}
                    />
                    <Bar dataKey="value" radius={[8, 8, 0, 0]} barSize={42}>
                      {comparison.map((entry) => (
                        <Cell key={entry.name} fill={entry.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="chart-card">
              <h3>Gastos por categoría</h3>
              {!categories.length ? (
                <div className="empty-state chart-empty">
                  <strong>No hay gastos este mes</strong>
                  <span>Las categorías aparecen cuando registrás un gasto.</span>
                </div>
              ) : (
                <div className="chart-box" style={{ height: Math.max(180, categories.length * 36) }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={categories} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 4 }}>
                      <XAxis type="number" hide />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={118}
                        tick={{ fill: "#c5d4cb", fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        formatter={(value) => money(Number(value))}
                        cursor={{ fill: "#ffffff10" }}
                        contentStyle={tooltipStyle}
                      />
                      <Bar dataKey="value" radius={[0, 7, 7, 0]} barSize={14}>
                        {categories.map((entry, index) => (
                          <Cell key={entry.name} fill={CATEGORY_COLORS[index % CATEGORY_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
