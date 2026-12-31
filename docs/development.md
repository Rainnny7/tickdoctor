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
| `rules/` | The rule packs and the settings catalogue, as YAML |
| `src/rules/` | Reading those files and the ones a user adds |
| `src/core/result/` | Cleaning a report, and the [JSON result](result.md) |
| `src/cli/` | Arguments, downloads and text output |
| `src/mcp/` | The MCP server for AI agents |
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

Rules are YAML files in `rules/`, one per pack. To add your own, write a file like
this and pass it with `--rules-file my-rules.yaml`, or list it under `rulesFiles`
in config.json. A rule with the id of a built-in one replaces it.

```yaml
pack: my-rules
about: Costs of our own plugins.
applies: { platform: any, minecraft: any }
rules:
  - id: shop-price-lookup
    title: Shop prices read again and again
    tags: [paper]
    applies: { platform: [paper, folia], minecraft: ">=1.21.1 <26.4" }
    when:
      frame: { class: com.example.shop.Prices, method: [load, parse] }
      under: tick
    why: The price list is read from disk for each lookup.
    fix:
      owner: Set `cache-prices` to true in the settings of the shop plugin.
      developer: Read the prices once and keep them.
    source: https://example.com/shop/performance
    checked: 2026-12-30
    examples:
      match: [[com.example.shop.Prices#load, net.minecraft.server.MinecraftServer#tickServer]]
      miss: [[com.example.shop.Prices#load, java.lang.Thread#run]]
```

| Field | Meaning |
|---|---|
| `applies` | Server software and Minecraft versions. A rule may override either part of the pack's |
| `when.frame` | A `class`, a `package`, or either with a `method` list or `methodPrefix`. Combine with `any`, `all` and `not` |
| `when.under` | A caller further out must match this too. `tick` stands for the tick loop |
| `when.maxDepth` | How far from the running method the frame may be; 1 is the running method itself |
| `when.wait` | A kind of wait instead of a frame: `lock`, `chunk`, `future`, `database`, `network`, `file`, `other` |
| `fix` | `owner` for people who run the server, `developer` for people who write the code. At least one |
| `gameplay` | A change players feel: `change`, `effect` and `undo` |
| `scan` | Code for `scan` to find: `match`, `except` and `examples`. Written as code, where `*Map` is a name ending in Map, `_` any name, `...` anything, and `"*x*"` text holding x |
| `source`, `checked` | An https link that backs the rule up, and the day it was last checked |
| `examples` | Stacks, running method first, that must and must not match. A rule that fails its own examples is an error |

Files are checked strictly: an unknown field or bad value is an error naming the
file, rule and field. Rules hold no regular expressions, and size and depth are
limited, so a file from a stranger is safe to load. Its text is shown as it is and
its links are never opened.

A frame must name a class and method that really appear in stacks. Check them
against server mappings, library source or a real report. A frame that runs on
every call, such as a safety check, is not evidence that the check failed. Methods
the JIT always inlines are never frames: give those rules only `scan`. Tag a rule
`minecraft` when it uses Minecraft's own class names, which not every report holds.

`selectRules` leaves out rules that cannot be judged for a report, and `outcomesOf`
says for each rule whether it was found, not found, or could not be checked and why.

`rules/settings.yaml` lists server settings with their file, key and default for each
platform and version. `findSetting` looks one up. Add a new entry when a version
moves a setting, with a link to the source that shows it.

- Native `libjvm.so` symbols only resolve on JDK builds that ship them.
- Folia thread names differ between versions: `Region Scheduler Thread #N` and
  `Folia Region Scheduler Thread #N`.
- Generated classes carry an address suffix that changes on every restart.

## Allocation profiles

async-profiler records an allocation at the JVM stub that performs it, so bytes
are walked up each node's stack to the nearest of your methods, or failing that
the nearest application frame.

## The result

`safeReport` in `src/core/result/clean.ts` runs right after decoding and keeps only
the fields it names. Every output starts from it, so to use another field of a report,
add it there, and to the lists in `test/privacy.test.ts`.

`src/core/result/types.ts` is the format. After changing it, run
`npm run result-schema`, which writes `docs/result.schema.json`. A test fails while
the two differ. Raise `version` when a field goes away or changes its meaning.

## Wire format

- `ThreadNode.children` is a flat pool; `children_refs` are indices into it.
- `times[i]` pairs with `time_windows[i]`.
- Window ids come from a clock with a random offset of up to 30 seconds, so
  `WindowStatistics.start_time` / `end_time` are the reliable times.
- In allocation mode the values are bytes, not milliseconds.
- `proto/` is the source of truth. After changing it, run `npm run schema`, which
  writes `src/core/format/schema.ts`. A test fails while the two differ.
- protobufjs compiles its decoders at run time, so a page with a strict
  Content-Security-Policy has to allow `unsafe-eval`.

## The call tree

Threads are decoded by hand into arrays (`CallTree` in `src/core/format/types.ts`),
because one object for each of 300,000 nodes needs hundreds of megabytes. A node
is a number that indexes those arrays. `frame[node]` is the number of its method,
the same in every thread. Use `perFrame` in `src/core/tree/calltree.ts` for
anything that depends only on the method, so that it runs once for each method
and not once for each node.
