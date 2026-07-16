/**
 * Deterministic entity extraction — no LLM, so the worker runs key-free.
 *
 * In a leadership assessment each executive gets one `##` section whose heading
 * is `Name — Role` (em-dash). That heading is already the chunk's section_ref,
 * so the people table falls out of the chunking we do anyway.
 *
 * Why (org_id, name, role) and never name alone: the corpus is seeded with
 * colliding first names on purpose — PC1's CFO "Priya Balakrishnan" vs PC2's
 * COO "Priya Nair", a CEO "Marcus Reuben" vs an unrelated persona "Marcus".
 * Keying on name would merge two different humans into one profile, which is
 * the single worst failure this product can have. The key is the defence.
 */

export type Person = { name: string; role: string };

/** `Name — Role`, tolerating em-dash, en-dash, or a spaced hyphen. */
const NAME_ROLE = /^(.+?)\s+[—–-]\s+(.+)$/;

/**
 * Headings that carry a dash but describe a document section, not a human.
 * e.g. "Team-level synthesis (WATCH — improving)" parses as a name/role pair
 * unless we say otherwise; so does the document's own H1.
 */
const NOT_A_PERSON =
  /\b(synthesis|summary|overview|appendix|methodology|how to read|team-level|seat under review|scorecard|legend|caveat|assessment|re-assessment|review|notes?)\b/i;

/**
 * A person's name is a short run of capitalised tokens — allowing initials
 * ("W. Tran"), honorifics ("Dr. L. Ortiz"), and non-ASCII letters ("Tomás
 * Iglesias", "Anika Sørensen"). Requiring >= 2 tokens also drops bare-title
 * headings like "CEO — (seat under review)".
 */
function looksLikePersonName(name: string): boolean {
  if (!name || name.length > 60) return false;
  if (/[()\/\d:]/.test(name)) return false;
  const tokens = name.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 5) return false;
  return tokens.every((t) => /^\p{Lu}[\p{L}'’.\-]*$/u.test(t));
}

/** Parse a chunk section_ref into a person, or null if it isn't one. */
export function parsePerson(sectionRef: string | null | undefined): Person | null {
  if (!sectionRef) return null;
  const m = NAME_ROLE.exec(sectionRef.trim());
  if (!m) return null;

  const name = m[1].trim();
  const role = m[2].trim();

  if (NOT_A_PERSON.test(name) || NOT_A_PERSON.test(role)) return null;
  if (!looksLikePersonName(name)) return null;
  if (!role || role.length > 80) return null;

  return { name, role };
}
