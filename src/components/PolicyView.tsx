import { AIRPORTS, BOOKINGS, FLIGHTS } from "@/policy/data";
import { GUARDRAILS, RULE_TABLE } from "@/policy/rules";
import { Card, Pill, SectionTitle } from "./ui";

const th = "px-3 py-2 text-left text-[11.5px] font-medium text-fg-subtle";
const td = "px-3 py-2.5 align-top";

const delay = (m: number) => `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} m`;

export function PolicyView() {
  const disrupted = FLIGHTS.filter((f) => f.status !== "scheduled");
  return (
    <div className="space-y-8 p-5 text-[13px] text-fg-muted">
      <section>
        <SectionTitle hint="The scenarios the agent is handling today.">Disrupted flights</SectionTitle>
        <Card className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className={th}>Flight</th>
                <th className={th}>Route</th>
                <th className={th}>Status</th>
                <th className={th}>Cause</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {disrupted.map((f) => (
                <tr key={f.flight_no}>
                  <td className={`${td} font-mono text-fg`}>{f.flight_no}</td>
                  <td className={td}>
                    {AIRPORTS[f.origin].city} → {AIRPORTS[f.destination].city}
                  </td>
                  <td className={td}>{f.status === "cancelled" ? <Pill tone="bad">Cancelled</Pill> : <Pill tone="warn">Delayed {delay(f.delay_minutes)}</Pill>}</td>
                  <td className={td}>
                    {f.cause}
                    <span className="block text-[12px] text-fg-subtle">{f.cause_category === "extraordinary" ? "Extraordinary" : "Airline-controllable"}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </section>

      <section>
        <SectionTitle
          hint={
            <>
              Implemented in <code className="font-mono text-fg-muted">src/policy/rules.ts</code>. The agent explains these results; it never computes them.
            </>
          }
        >
          Disruption policy
        </SectionTitle>
        <Card className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className={th}>Rule</th>
                <th className={th}>Trigger</th>
                <th className={th}>Entitlement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {RULE_TABLE.map((r) => (
                <tr key={r.id}>
                  <td className={td}>
                    <span className="font-mono text-[12px] font-medium text-fg">{r.id}</span>
                    {r.illustrative && (
                      <span className="mt-1 block">
                        <Pill>illustrative</Pill>
                      </span>
                    )}
                  </td>
                  <td className={td}>{r.trigger}</td>
                  <td className={td}>
                    {r.entitlement}
                    {r.note && <span className="mt-1 block text-[12px] text-fg-subtle">{r.note}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <p className="mt-2 text-[12px] text-fg-subtle">
          Overlays apply only to departures <em>from</em> that country: SIN→CGK does not get <span className="font-mono">O-ID-DELAY</span>; CGK→SIN does.
        </p>
      </section>

      <section>
        <SectionTitle hint="Checked in code before any tool result reaches the model.">Guardrails</SectionTitle>
        <div className="grid gap-2 md:grid-cols-2">
          {GUARDRAILS.map((g) => (
            <Card key={g.id} className="p-3">
              <div className="flex items-center gap-2">
                <Pill tone="accent" mono>
                  {g.id}
                </Pill>
                <span className="font-medium text-fg">{g.rule}</span>
              </div>
              <p className="mt-1.5 text-[12.5px] text-fg-subtle">{g.enforcement}</p>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionTitle hint="Use any reference and surname in the chat.">Mock bookings</SectionTitle>
        <Card className="overflow-x-auto">
          <table className="w-full">
            <thead className="border-b border-line bg-canvas">
              <tr>
                <th className={th}>Booking</th>
                <th className={th}>Flight</th>
                <th className={th}>Situation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {BOOKINGS.map((b) => {
                const f = FLIGHTS.find((x) => x.flight_no === b.flight_no)!;
                return (
                  <tr key={b.booking_ref}>
                    <td className={td}>
                      <span className="font-mono text-fg">{b.booking_ref}</span>
                      <span className="block text-[12px] text-fg-subtle">{b.last_name}</span>
                    </td>
                    <td className={td}>
                      <span className="font-mono text-fg">{f.flight_no}</span>
                      <span className="block text-[12px] text-fg-subtle">
                        {AIRPORTS[f.origin].city} → {AIRPORTS[f.destination].city}
                      </span>
                    </td>
                    <td className={td}>
                      {f.status === "cancelled" ? "Cancelled" : f.status === "delayed" ? `Delayed ${delay(f.delay_minutes)}` : "On time"} · {b.passengers.length} pax,{" "}
                      {b.cabin}
                      {b.passengers.some((p) => p.ssr.length) && ` · SSR ${b.passengers.flatMap((p) => p.ssr).join(", ")}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      </section>
    </div>
  );
}
