import {
  type Candidate,
  type Cut,
  type Options,
  similarity,
  isCta,
  conflictingClaims,
  placementKind,
  usableCandidate,
} from "./rules";

// The model judges meaning. The application supplies only combinations that
// already satisfy arithmetic constraints, so it never asks a model to do timing math.
export function planChoices(
  candidates: Candidate[],
  options: Options,
  history: Cut[],
) {
  const min = options.target * 0.83,
    max = options.target * 1.22;
  const eligible = candidates
    .filter(
      (c) =>
        usableCandidate(c) && c.end > c.start && c.end - c.start <= max * 0.3,
    )
    .slice(0, 300);
  const near = new Map<string, boolean>();
  const same = (a: Candidate, b: Candidate) => {
    const key = [a.id, b.id].sort().join("|");
    if (!near.has(key)) near.set(key, similarity(a.text, b.text) > 0.82);
    return near.get(key)!;
  };
  const roleOrder = (c: Candidate) =>
    placementKind(c) === "opening"
      ? -1
      : c.role === "问题"
        ? 0
        : c.role === "观点"
          ? 1
          : isCta(c)
            ? 4
            : 2;
  type State = {
    clips: Candidate[];
    duration: number;
    source: Map<string, number>;
    last: number;
    score: number;
  };
  let beam: State[] = [
    { clips: [], duration: 0, source: new Map(), last: -1, score: 0 },
  ];
  const valid: State[] = [];
  for (let depth = 0; depth < 6; depth++) {
    const next: State[] = [];
    for (const s of beam)
      for (let i = s.last + 1; i < eligible.length; i++) {
        const c = eligible[i],
          duration = s.duration + c.end - c.start;
        if (
          duration > max ||
          s.clips.some((p) => same(p, c)) ||
          (placementKind(c) === "opening" &&
            (isCta(c) ||
              s.clips.some((p) => placementKind(p) === "opening"))) ||
          (isCta(c) && s.clips.some((p) => isCta(p)))
        )
          continue;
        const source = new Map(s.source);
        source.set(c.hash, (source.get(c.hash) || 0) + c.end - c.start);
        if ([...source.values()].some((d) => d > max * 0.3)) continue;
        const clips = [...s.clips, c];
        if (conflictingClaims(clips)) continue;
        const score =
          Math.abs(duration - (options.target * (depth + 1)) / 5) +
          clips.reduce((n, x) => n + x.warnings.length, 0) * 0.6 -
          source.size;
        const x = { clips, duration, source, last: i, score };
        if (
          clips.length >= 4 &&
          duration >= min &&
          source.size >= 4 &&
          [...source.values()].every((d) => d / duration <= 0.30001) &&
          !history.some(
            (h) =>
              clips
                .filter((c) => h.clips.some((p) => same(c, p)))
                .reduce((n, c) => n + c.end - c.start, 0) /
                duration >
              0.65,
          )
        )
          valid.push(x);
        if (depth < 5 && duration < max) next.push(x);
      }
    // Preserve varied source sets instead of filling the beam with near copies.
    const groups = new Map<string, number>();
    beam = next
      .sort((a, b) => a.score - b.score)
      .filter((s) => {
        const key = [...s.source.keys()].sort().join("|");
        const n = groups.get(key) || 0;
        groups.set(key, n + 1);
        return n < 12;
      })
      .slice(0, 700);
  }
  const uses = new Map<string, number>(),
    result: { id: string; clips: Candidate[]; duration: number }[] = [];
  const pool = valid
    .sort(
      (a, b) =>
        Math.abs(a.duration - options.target) -
        Math.abs(b.duration - options.target),
    )
    .slice(0, 5000);
  while (pool.length && result.length < 120) {
    let best = 0,
      score = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const s = pool[i],
        v =
          Math.abs(s.duration - options.target) +
          s.clips.reduce(
            (n, c) => n + c.warnings.length + (uses.get(c.id) || 0) * 2,
            0,
          );
      if (v < score) {
        score = v;
        best = i;
      }
    }
    const s = pool.splice(best, 1)[0];
    for (const c of s.clips) uses.set(c.id, (uses.get(c.id) || 0) + 1);
    result.push({
      id: "p" + result.length,
      clips: s.clips.sort((a, b) => roleOrder(a) - roleOrder(b)),
      duration: s.duration,
    });
  }
  return result;
}

// Select whole batches that already satisfy cross-output diversity. The model
// chooses meaning, rather than being asked to calculate pairwise overlap.
export function planBundles(
  choices: ReturnType<typeof planChoices>,
  count: number,
) {
  const near = new Map<string, boolean>();
  const shared = (a: (typeof choices)[number], b: (typeof choices)[number]) =>
    a.clips
      .filter((c) =>
        b.clips.some((p) => {
          const key = [c.id, p.id].sort().join("|");
          if (!near.has(key)) near.set(key, similarity(c.text, p.text) > 0.82);
          return near.get(key);
        }),
      )
      .reduce((n, c) => n + c.end - c.start, 0) / a.duration;
  const overlap = new Map<string, number>();
  const ratio = (a: (typeof choices)[number], b: (typeof choices)[number]) => {
    const key = [a.id, b.id].sort().join("|");
    if (!overlap.has(key))
      overlap.set(key, Math.max(shared(a, b), shared(b, a)));
    return overlap.get(key)!;
  };
  const result: { id: string; plans: typeof choices }[] = [];
  const seen = new Set<string>();
  for (const seed of choices) {
    const picked = [seed];
    while (picked.length < count) {
      const next = choices
        .filter(
          (c) =>
            !picked.includes(c) && picked.every((p) => ratio(c, p) <= 0.65),
        )
        .sort((a, b) =>
          picked.reduce((n, p) => n + ratio(a, p) - ratio(b, p), 0),
        )[0];
      if (!next) break;
      picked.push(next);
    }
    const key = picked
      .map((c) => c.id)
      .sort()
      .join("|");
    if (picked.length === count && !seen.has(key)) {
      seen.add(key);
      result.push({ id: "b" + result.length, plans: picked });
    }
    if (result.length === 12) break;
  }
  return result;
}
