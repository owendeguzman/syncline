import type { InboundEvent, TaskPayload } from "./types";

export type MapResult = { task: TaskPayload } | { skip: string };

const URGENT_LABEL = /bug|regression|crash|security|p0|p1/i;

/**
 * The routing rules: which GitHub activity becomes a task, and how urgent it is.
 * Anything returning `skip` is stored with the reason, so it's clear why no task was made.
 */
export function mapEventToTask(event: InboundEvent): MapResult {
  const { repo, number, title, author, authorIsBot, url, labels, draft } = event.data;

  if (authorIsBot) return { skip: `Opened by a bot (@${author}). Automation handles these.` };

  if (event.type === "pr.opened") {
    if (draft) return { skip: "Draft pull request. A review task is made once it's ready." };
    return {
      task: {
        title: `Review PR #${number}: ${title}`,
        description: `@${author} opened a pull request in ${repo}.`,
        dueInDays: 2,
        priority: "normal",
        link: url,
      },
    };
  }

  const urgent = labels.some((l) => URGENT_LABEL.test(l));
  return {
    task: {
      title: `Triage #${number}: ${title}`,
      description: `@${author} opened an issue in ${repo}${labels.length ? ` (labels: ${labels.join(", ")})` : ""}.`,
      dueInDays: urgent ? 1 : 3,
      priority: urgent ? "high" : "normal",
      link: url,
    },
  };
}
