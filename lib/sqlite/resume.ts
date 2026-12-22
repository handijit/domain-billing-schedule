import {
  resumeDay,
  sameOccurrences,
} from "@handijitcom/domain-billing-schedule";
import type { CalendarRule } from "@handijitcom/recurrence";

type Resumable = { rule: CalendarRule; resumeOn: string | null };

/**
 * The first day a saved recurring charge or task may fall on: as given, else as it was. A rule
 * changed after an occurrence (`last`, its planned day) was carried out goes on from the old
 * rule's next period.
 */
const resumeOnOf = (
  input: { rule: CalendarRule; resumeOn?: string | null },
  current: Resumable | null,
  last: string | null
): string | null => {
  const given =
    input.resumeOn === undefined ? (current?.resumeOn ?? null) : input.resumeOn;
  if (
    current === null ||
    last === null ||
    sameOccurrences(current.rule, input.rule)
  )
    return given;
  const next = resumeDay(current.rule, last);
  return given !== null && given > next ? given : next;
};

export { resumeOnOf };
