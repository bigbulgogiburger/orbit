import type { App } from "../core/app.ts";
import type { Person } from "../org/projects.ts";
import { coalesce, composeCards, loadCards, type Attention, type Cards } from "./attention.ts";
import type { CardState } from "./gitcards.ts";
import { cardStateOff } from "./offload.ts";

const sharedCards = coalesce<App, Cards>();

/** Same card snapshot and per-person authorization as the attention list. Preserve the existing order. */
export async function attentionWithDecisionTimes(app: App, person: Person): Promise<Attention> {
  const cards = await sharedCards(app, () => loadCards(app, (path, head, base) => cardStateOff(app, path, head, base, undefined, true)));
  const result = composeCards(app, person, cards);
  const states = new Map<string, CardState | null>();
  const remember = (href: string, state: CardState): void => {
    if (state.available) states.set(href, states.has(href) ? null : state);
  };
  for (const project of cards.projects) {
    for (const repo of project.repos) {
      const entry = cards.byRepo.get(`${project.id}\n${repo.rootCommit}`);
      if (!entry) continue;
      const href = `#/projects/${project.id}/repos/${repo.rootCommit}`;
      const rangeHref = (head: string, base: string) => `${href}?head=${head}&base=${base}`;
      remember(href, entry.s);
      if (entry.ws && entry.watch && !(entry.s.available && entry.ws.cardId === entry.s.cardId)) {
        remember(rangeHref(entry.watch.head, entry.watch.base), entry.ws);
      }
      for (const { c, cs } of entry.candidates) remember(rangeHref(c.head, c.base), cs);
    }
  }
  for (const row of [...result.items, ...result.readOnlyDecisions ?? []]) {
    if (row.at !== null || (row.kind !== "decide" && row.kind !== "apply")) continue;
    const state = states.get(row.href);
    const latest = state?.available ? state.versions?.find((v) => v.version === state.latest) : undefined;
    if (row.kind === "decide" && latest?.state === "OPEN" && latest.fresh) row.at = latest.issuedAt ?? null;
    if (row.kind === "apply" && latest?.state === "ANSWERED" && !latest.applied) row.at = latest.answeredAt ?? null;
  }
  return result;
}
