# Development

There is no build step: Node runs the TypeScript directly by stripping types.

```bash
npm run typecheck
npm test
```

`test/support/fixture.ts` writes made-up reports in spark's wire shape with a
known problem planted in them. Real reports are never committed.

## Layout

| Folder | Holds |
|---|---|
| `src/core/` | Everything that reads a report and judges it. Runs in a browser too, so it never touches files or the network |
| `src/cli/` | Arguments, downloads and text output |
| `src/source/` | Finding and reading your own source code |
| `src/hprof/` | Reading Java heap dumps |

## How attribution works

- **Idle time is left out** of percentages, so a large pool of sleeping threads
  does not shrink every figure towards zero. Blocked and unclear waits stay in,
  charged to the method that waited.
- **Per node, not per frame.** A frame such as `ConcurrentHashMap#get` occurs on
  many call paths, so each node's own time is walked up its own stack.
- **Called time goes to the caller.** Time in the JDK, netty and shaded
  libraries is charged to the code that called them.
- **Plugin guesses.** spark names only some classes. A miss is widened to a
  package prefix of three or more segments that belongs to exactly one plugin.
- **Windows.** A window is a minute. The timeline marks the worst ones, which
  needs at least two with tick statistics.

## How the ranked list is made

`src/core/findings/` turns the call trees into a verdict and a list.

- **The verdict uses only tick rate and tick times**, never the call tree. Every
  profile has a largest cost, on a healthy server too.
- **Each sample goes to one row**: waits first, then plugins, single costly
  methods, and areas of the server. So the rows and the rest add up to 100%.
- **Roles are never mixed.** Shares are of the busy time of one kind of thread.
- **Too little data is an answer.** Under about 500 busy samples nothing is ranked.
- `findProblems` returns plain data. The text output is one way to show it.

## Rules

A rule explains a problem that was already measured. It never creates a row.

A rule has a `trace` signal (a frame that ran) and/or a `source` signal (a line
of your code). `under` requires a caller further out, for example the tick loop,
and `maxDepth` limits how far from the leaf the frame may be. Packs live in
`src/core/rules/`.

A `trace` regex must name a `class#method` that really appears in stacks. Check
it against server mappings, library source or a real report. A frame that runs
on every call, such as a safety check, is not evidence that the check failed.
Methods the JIT always inlines are never frames: make those rules source-only.

- Native `libjvm.so` symbols only resolve on JDK builds that ship them.
- Folia thread names differ between versions: `Region Scheduler Thread #N` and
  `Folia Region Scheduler Thread #N`.
- Generated classes carry an address suffix that changes on every restart.

## Allocation profiles

async-profiler records an allocation at the JVM stub that performs it, so bytes
are walked up each node's stack to the nearest of your methods, or failing that
the nearest application frame.

## Wire format

- `ThreadNode.children` is a flat pool; `children_refs` are indices into it.
- `times[i]` pairs with `time_windows[i]`.
- Window ids come from a clock with a random offset of up to 30 seconds, so
  `WindowStatistics.start_time` / `end_time` are the reliable times.
- In allocation mode the values are bytes, not milliseconds.
