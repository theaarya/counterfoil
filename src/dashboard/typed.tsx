import type { Child, FC } from "hono/jsx";
import type { TypedKind } from "../db/assets";
import type { AssetsView } from "../db/queries";
import type { Person } from "./pages";

// The fields of everything typed in by hand, shared by the forms that add an entry (Wealth → Add) and the ones that
// correct it (open its row). `of` is the entry being corrected.

type Entry<K extends keyof AssetsView> = AssetsView[K][number];

/** Paise as the rupees a number field holds. */
const major = (minor: number | null | undefined) => (minor == null ? undefined : String(minor / 100));

export const PersonSelect: FC<{ people: Person[]; personId: string | null; name?: string }> = ({ people, personId, name = "personId" }) => (
  <label>
    Person
    <select name={name} required>
      {personId || people.length === 1 ? null : <option value="">Choose</option>}
      {people.map((p) => (
        <option value={p.id} selected={p.id === personId}>{p.displayName}</option>
      ))}
    </select>
  </label>
);

const Pick: FC<{ label: string; name: string; options: Record<string, string>; value?: string | null }> = ({ label, name, options, value }) => (
  <label>
    {label}
    <select name={name}>
      {Object.entries(options).map(([id, text]) => (
        <option value={id} selected={id === value}>{text}</option>
      ))}
    </select>
  </label>
);

const Amount: FC<{ label: string; name: string; value?: string; required?: boolean; min?: string; max?: string; step?: string }> = ({ label, name, value, required, min = "0.01", max, step = "0.01" }) => (
  <label>
    {label}
    <input name={name} type="number" step={step} min={min} max={max} required={required} inputmode="decimal" value={value} />
  </label>
);

interface Who {
  people: Person[];
  personId: string | null;
}

export const CashFields: FC<Who & { of?: Entry<"manual"> }> = ({ people, personId, of }) => (
  <>
    <PersonSelect people={people} personId={of?.personId ?? personId} />
    <div class="pair">
      <label>Label<input name="label" required maxlength={120} placeholder="Home safe" value={of?.label} /></label>
      <Amount label={`Amount (${of?.currency ?? "₹"})`} name="amount" required value={major(of?.amountMinor)} />
    </div>
    {of ? <input type="hidden" name="currency" value={of.currency} /> : null}
  </>
);

export const GoldFields: FC<Who & { of?: Entry<"manual"> }> = ({ people, personId, of }) => (
  <>
    <PersonSelect people={people} personId={of?.personId ?? personId} />
    <label>Item<input name="label" required maxlength={120} placeholder="Chain" value={of?.label} /></label>
    <div class="pair">
      <Amount label="Weight (g)" name="weightG" step="0.001" min="0.001" required value={of?.weightG?.toString()} />
      <Amount label="Purity (karat or 0.916)" name="purity" step="0.001" min="0.001" max="24" required value={of?.purity?.toString() ?? "22"} />
    </div>
    <div class="pair">
      <Amount label="Gold value (₹)" name="goldValue" value={major(of?.goldValueMinor)} />
      <Amount label="Making (₹)" name="making" min="0" value={major(of?.makingMinor)} />
    </div>
    <div class="pair">
      <Amount label="GST (₹)" name="gst" min="0" value={major(of?.gstMinor)} />
      <label>Bought on<input name="acquiredOn" type="date" value={of?.acquiredOn ?? undefined} /></label>
    </div>
  </>
);

export const DepositFields: FC<Who & { of?: Entry<"deposits"> }> = ({ people, personId, of }) => (
  <>
    <div class="pair">
      <PersonSelect people={people} personId={of?.personId ?? personId} />
      <Pick label="Type" name="kind" options={{ FD: "FD", RD: "RD" }} value={of?.kind} />
    </div>
    <div class="pair">
      <label>Bank or post office<input name="institution" required maxlength={120} value={of?.institution} /></label>
      <label>Account no. (last 4 kept)<input name="accountNumber" maxlength={40} placeholder={of?.maskedNumber ?? undefined} /></label>
    </div>
    <div class="pair">
      <Amount label="FD principal (₹)" name="principal" value={major(of?.principalMinor)} />
      <Amount label="RD per month (₹)" name="monthlyInstallment" value={major(of?.installmentMinor)} />
    </div>
    <div class="pair">
      <Amount label="Rate (%)" name="ratePct" min="0" max="30" required value={of?.ratePct.toString()} />
      <Pick label="Compounding" name="compounding" options={{ quarterly: "Quarterly", monthly: "Monthly", half_yearly: "Half-yearly", yearly: "Yearly", simple: "Simple" }} value={of?.compounding} />
    </div>
    <div class="pair">
      <label>Start<input name="startDate" type="date" required value={of?.startDate} /></label>
      <label>Maturity<input name="maturityDate" type="date" required value={of?.maturityDate} /></label>
    </div>
  </>
);

export const LoanFields: FC<Who & { of?: Entry<"ious">; today?: string }> = ({ people, personId, of, today }) => (
  <>
    <div class="pair">
      <PersonSelect people={people} personId={of?.personId ?? personId} />
      <Pick label="Direction" name="direction" options={{ lent: "We lent", borrowed: "We borrowed" }} value={of?.direction} />
    </div>
    <div class="pair">
      <label>With<input name="counterparty" required maxlength={120} value={of?.counterparty} /></label>
      <Amount label={`Amount (${of?.currency ?? "₹"})`} name="principal" required value={major(of?.principalMinor)} />
    </div>
    <div class="pair">
      <label>Start<input name="startDate" type="date" required value={of?.startDate} /></label>
      <label>Due<input name="dueDate" type="date" value={of?.dueDate ?? undefined} /></label>
    </div>
    {of ? (
      <div class="pair">
        <input type="hidden" name="currency" value={of.currency} />
        <Amount label="Paid back now" name="paidBack" />
        <label>On<input name="paidOn" type="date" max={today} value={today} /></label>
      </div>
    ) : null}
  </>
);

export const ClaimFields: FC<Who & { of?: Entry<"manual"> }> = ({ people, personId, of }) => (
  <>
    <PersonSelect people={people} personId={of?.personId ?? personId} />
    <div class="pair">
      <label>Claim<input name="label" required maxlength={120} placeholder="Travel refund" value={of?.label} /></label>
      <Amount label="Expected amount" name="expectedAmount" required value={major(of?.amountMinor)} />
    </div>
    <Pick label="Currency" name="currency" options={{ INR: "INR", USD: "USD" }} value={of?.currency} />
  </>
);

export const PolicyFields: FC<{ people: Person[]; of?: Entry<"policies"> }> = ({ people, of }) => {
  const insured = (of?.insured ?? "").split(",");
  return (
    <>
      <div class="pair">
        <label>Insurer<input name="insurer" required maxlength={120} value={of?.insurer} /></label>
        <Pick label="Type" name="kind" options={{ health: "Health", life: "Life", term: "Term", vehicle: "Vehicle", home: "Home", other: "Other" }} value={of?.kind} />
      </div>
      <div class="pair">
        <label>Plan<input name="planName" maxlength={120} value={of?.planName ?? undefined} /></label>
        <label>Policy no. (last 4 kept)<input name="policyNumber" maxlength={40} /></label>
      </div>
      <div class="pair">
        <Amount label="Cover (₹)" name="cover" step="1" min="1" value={major(of?.coverMinor)} />
        <Amount label="Premium (₹)" name="premium" value={major(of?.premiumMinor)} />
      </div>
      <div class="pair">
        <Pick label="Paid" name="premiumFrequency" options={{ yearly: "Yearly", half_yearly: "Half-yearly", quarterly: "Quarterly", monthly: "Monthly", single: "Once" }} value={of?.premiumFrequency} />
        <label>Next premium due<input name="renewalDate" type="date" value={of?.renewalDate ?? undefined} /></label>
      </div>
      <label>
        Insured
        <select name="insured" multiple required size={Math.min(4, people.length)}>
          {people.map((p) => (
            <option value={p.id} selected={insured.includes(p.id)}>{p.displayName}</option>
          ))}
        </select>
      </label>
    </>
  );
};

/** An entry's own form, under its row: save what changed, or take it off. */
export const CorrectForm: FC<{ kind: TypedKind; id: number; off?: string; children?: Child }> = ({ kind, id, off = "Take off", children }) => (
  <form class="quick" method="post" action={`/wealth/typed/${kind}`}>
    <input type="hidden" name="id" value={String(id)} />
    {children}
    <div class="actions">
      <button type="submit">Save</button>
      <button type="submit" class="ghost" name="off" value="1" formnovalidate>{off}</button>
    </div>
  </form>
);
