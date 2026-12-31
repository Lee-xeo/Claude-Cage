import { useEffect, useEffectEvent } from "react";
import { api } from "./api";

// /status reports only the latest job. A short job can finish and be
// replaced between polls. Resolve our own receipt, never its successor.
export function useSubmittedJob(pending, current, onResult, onReadError) {
  const id = pending?.id;
  const observed = id && current?.id === id ? current : null;
  const otherId = id && !observed && current?.id !== pending.previousId ? current?.id : null;
  const finish = useEffectEvent(onResult);
  const fail = useEffectEvent(onReadError);

  useEffect(() => {
    if (observed) {
      if (!observed.running) finish(observed);
      return;
    }
    // The status from before submission can still be on screen.
    if (!otherId) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function readResult() {
      let job;
      try {
        job = await api("/agent/jobs/" + encodeURIComponent(id), undefined, "GET", {}, { signal });
      } catch (error) {
        if (!signal.aborted) fail(error.status === 410 ? null : error);
        return;
      }
      if (signal.aborted) return;
      if (job?.id !== id || typeof job.running !== "boolean") {
        fail(null);
      } else if (!job.running) {
        finish(job);
      }
    }
    void readResult();
    return () => controller.abort();
  }, [id, observed, otherId]);
}
