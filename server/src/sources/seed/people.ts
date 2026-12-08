import type pg from "pg";
import type { RoleId } from "../../platform/roles.ts";

// Twenty made-up people with consistent records across the three sources. Names, identifiers and
// addresses are invented; identifiers start with FAKE/ADDR/ACCT so nobody mistakes them for real ones.
// Deliberate mismatches for the demo:
//   person 3 moved recently (address `since` is within the last three months)
//   persons 5 and 6 earn above the housing scheme's ₹3,00,000 limit
//   person 7 has no bank account

const FIRST = ["Asha", "Bhavesh", "Chitra", "Dev", "Esha", "Farhan", "Gauri", "Harsh", "Isha", "Jatin",
  "Kavya", "Lakshya", "Meher", "Nikhil", "Ojas", "Pari", "Rehan", "Saanvi", "Tanay", "Uma"];
const LAST = ["Demo", "Sample", "Testwala", "Placeholder"];
const CITIES: Array<[city: string, state: string, pin: string]> = [
  ["Pune", "Maharashtra", "411001"], ["Nashik", "Maharashtra", "422001"], ["Indore", "Madhya Pradesh", "452001"],
  ["Jaipur", "Rajasthan", "302001"], ["Surat", "Gujarat", "395001"], ["Mysuru", "Karnataka", "570001"],
];
const DAY = 86_400_000;

export type SeedPerson = {
  n: number;
  name: string;
  panLike: string;
  addressId: string;
  accountNo: string | null;
  dateOfBirth: string;
  idLast4: string;
  line1: string;
  city: string;
  state: string;
  pincode: string;
  /** Days before seeding that the person moved in. */
  movedInDaysAgo: number;
  /** Rupees. */
  annualIncome: number;
  /** Rupees. */
  balance: number;
  /** Rupees, the monthly salary credited in bank transactions. */
  monthlySalary: number;
};

export const PEOPLE: readonly SeedPerson[] = Array.from({ length: 20 }, (_, i) => {
  const n = i + 1;
  const [city, state, pincode] = CITIES[i % CITIES.length]!;
  const annualIncome = n === 5 ? 420_000 : n === 6 ? 365_000 : 120_000 + ((n * 37_000) % 170_000);
  return {
    n,
    name: `${FIRST[i]} ${LAST[i % LAST.length]}`,
    panLike: `FAKEP${1233 + n}F`,
    addressId: `ADDR-${String(n).padStart(4, "0")}`,
    accountNo: n === 7 ? null : `ACCT-${90_000_000 + n}`,
    dateOfBirth: `${1975 + (n % 25)}-${String((n % 12) + 1).padStart(2, "0")}-${String((n % 27) + 1).padStart(2, "0")}`,
    idLast4: String(4000 + n * 13).slice(-4),
    line1: `${10 + n}, Sample Lane ${n}`,
    city,
    state,
    pincode,
    movedInDaysAgo: n === 3 ? 40 : 400 + n * 90,
    annualIncome,
    balance: 8_000 + ((n * 7_919) % 90_000),
    monthlySalary: Math.round(annualIncome / 12),
  };
});

const paise = (rupees: number) => String(BigInt(Math.round(rupees * 100)));
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Each source's own view of a person, or null if that source doesn't know them. */
function recordsFor(roleId: RoleId, p: SeedPerson, now: number) {
  switch (roleId) {
    case "src_income_tax":
      return {
        externalId: p.panLike,
        records: {
          INCOME: {
            assessment_year: "2026-27",
            gross_annual_income: paise(p.annualIncome),
            filing_status: "FILED",
            verified_on: isoDate(now - (30 + p.n) * DAY),
          },
        },
      };
    case "src_address":
      return {
        externalId: p.addressId,
        records: {
          ADDRESS: { line1: p.line1, city: p.city, state: p.state, pincode: p.pincode, since: isoDate(now - p.movedInDaysAgo * DAY) },
          IDENTITY: { name: p.name, date_of_birth: p.dateOfBirth, id_last4: p.idLast4 },
        },
      };
    case "src_bank":
      if (!p.accountNo) return null;
      return {
        externalId: p.accountNo,
        records: {
          BANK_SUMMARY: {
            account_type: "SAVINGS",
            current_balance: paise(p.balance),
            avg_monthly_balance_6m: paise(Math.round(p.balance * 0.9)),
          },
        },
      };
    default:
      throw new Error(`${roleId} is not a source`);
  }
}

/** Six months of believable activity: salary in, rent and a few payments out. */
function transactionsFor(p: SeedPerson, now: number) {
  const rows: Array<{ date: string; amount: string; type: "CREDIT" | "DEBIT"; narration: string }> = [];
  for (let m = 6; m >= 1; m--) {
    const monthStart = now - m * 30 * DAY;
    rows.push({ date: isoDate(monthStart + DAY), amount: paise(p.monthlySalary), type: "CREDIT", narration: "SALARY SAMPLE EMPLOYER" });
    rows.push({ date: isoDate(monthStart + 3 * DAY), amount: paise(Math.round(p.monthlySalary * 0.3)), type: "DEBIT", narration: "RENT TRANSFER" });
    rows.push({ date: isoDate(monthStart + 12 * DAY), amount: paise(900 + p.n * 40), type: "DEBIT", narration: "UPI GROCERY STORE" });
    rows.push({ date: isoDate(monthStart + 20 * DAY), amount: paise(450 + p.n * 15), type: "DEBIT", narration: "UPI ELECTRICITY BILL" });
  }
  return rows;
}

/** Loads the fake people into one source. Safe to run on every start-up: existing people are left alone. */
export async function seedSource(pool: pg.Pool, roleId: RoleId, now = Date.now()): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const p of PEOPLE) {
      const view = recordsFor(roleId, p, now);
      if (!view) continue;
      const inserted = await client.query(
        "INSERT INTO subjects (external_id, name) VALUES ($1, $2) ON CONFLICT (external_id) DO NOTHING RETURNING id",
        [view.externalId, p.name],
      );
      if (inserted.rowCount === 0) continue;
      const subjectId = inserted.rows[0].id;
      for (const [factType, data] of Object.entries(view.records)) {
        await client.query("INSERT INTO records (subject_id, fact_type, data) VALUES ($1, $2, $3)", [subjectId, factType, data]);
      }
      if (roleId === "src_bank") {
        for (const t of transactionsFor(p, now)) {
          await client.query(
            "INSERT INTO bank_transactions (subject_id, date, amount, type, narration) VALUES ($1, $2, $3, $4, $5)",
            [subjectId, t.date, t.amount, t.type, t.narration],
          );
        }
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
