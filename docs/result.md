# The JSON result

`--json` prints one JSON object about a report. It is made to be shared: it leaves
out who ran the profiler, addresses, config files and the like. It does hold the names
of worlds and the coordinates of crowded places. The MCP server gives the same data to AI
agents.

```bash
tickdoctor YOUR_CODE --json > result.json
```

[result.schema.json](result.schema.json) describes every field. It is generated from
`src/core/result/types.ts`.

## Shape

| Field | Holds |
|---|---|
| `format`, `version` | Always `tickdoctor`, and a number that goes up when a field is removed or changes meaning. New fields do not raise it |
| `analysis` | A short hash of the code and rules of TickDoctor that judged the report, and of your own packages if a config names some. Results are only [compared](#comparing-reports) when it is the same. Null in a result from before it was noted |
| `report` | Kind of report, time, length, server software, plugins with versions |
| `findings` | Verdict, ranked problems for each group of threads, causes in the machine, what was different in the slow minutes, how many players fit, limits |
| `rules` | Known causes that were found, how many were not, and which could not be looked for and why |
| `runtime` | Java, processor, memory, tick times, garbage collection |
| `flags` | Advice on memory and collector flags |
| `details` | Hot methods, threads and minutes, for a time or lock report |
| `allocation` | Who allocates memory, for an allocation report |
| `heap` | Largest types, for a heap summary |
| `health` | Disk and what else needs attention, for a health report |
| `entities` | How many entities there were and of which types, and for a health report the most crowded places |
| `worthChecking` | Settings far more costly than their default that no problem names. Only while the server has a problem, and nothing measured what they cost |
| `knownSettings` | The settings and game rules TickDoctor knows, with their values, also those at their default |
| `overlaps` | Installed plugins or mods that do the same job |
| `updates` | Newer versions of plugins and mods. Null, unless `--check-updates` was given |
| `private` | Null, unless `--include-private` was given |

Every field is always there. One that does not apply is null, and so is a figure the server does not
measure, such as the tick rate of a proxy. Percentages go from 0
to 100, times are ms unless the name says otherwise, and dates are in UTC. The same
report always gives the same bytes.

A problem's `id`, such as `tick/plugin:Shop`, is the same in every report of a
server, so two recordings can be compared by it. The part before the slash is the
group of threads.

These fields are there for [comparisons](#comparing-reports):

| Field | Holds |
|---|---|
| `report.players` | Players on average over the recording |
| `report.entities`, `report.chunks` | Entities and loaded chunks on average |
| `report.slowTicks` | How many ticks a recording of slow ticks kept. 0 is a good result, and null means another kind of recording |
| `findings.recorded` | How much was sampled in all, and how many threads were busy, also when that is too little to rank problems |
| `plugins`, in each group | Everything a plugin or mod costs, its waits too, with its methods and what each waits for. From 0.1% of the group |
| `unlisted`, in each group | Costs too small for the list, down to 0.1%, so that one that fell out of it is not taken for gone |
| `msPerTick`, in each group | All of the group per tick |
| `evidence.deviation`, in each problem | How unsure the cost is, going by how much it differs between the minutes |
| `verdict.numbers.medianDeviationMs` | The same for the normal tick time |
| `check`, in each problem | How low the cost has to come before a comparison calls it a fall. `check.method` says it for the method to start with, and `check.notJudged` why a comparison leaves the row alone |

## The verdict

`verdict.level` covers the whole recording. `overloaded` also stands for a server that was
behind for part of it and keeps up now, and for one with too few ticks although its ticks are
short. The headline says which it is. The tick rate and tick times in `verdict.numbers` cover the
last minutes only, as spark keeps them, and the reasons name the period.

## Health reports

A health report (`/spark health upload`) holds the figures of the server and no code. So
its `findings` have a verdict and causes in the machine, and never a ranked problem:
`answerable.ok` is false, and `answerable.capture` is the command that records what
is slow.

## Proxies

A proxy has no ticks, so `verdict.level` is `healthy`, `problem`, `overloaded` or `unknown`, and
`verdict.proxy` says what that rests on: the cause, how many network threads there were, how much of their time they
worked or were held up, and the plugin and method that did it. `combined` is true when the
recording has only their average, in which one full thread can hide. `verdict.proxy` is null for
everything else.

Advice for proxies was checked under test load, not on a busy proxy with real players.

## Where the work of a plugin starts

A problem about a plugin has `starts`. `kinds` says how the server came to run the
plugin: timers, events, commands, mob goals or packets, and `other` where the stack does
not show it, as with many mods. `entries` are up to 8 methods of the plugin that were
called first, with their share of the problem, and `more` counts the rest. Helpers that only
pass work on are looked through, going by their name and by what they call, so one with an
unusual name can still appear.

`suspects` lists methods of plugins that were seen doing what can lead to a cost of the
server, such as writing items. Show its text with the list: it is no proof.

`spread` is true for a row that adds up many small costs. No single change removes
such a row. The others come first, and both groups are in order of size.

## One plugin or method

The answer about one plugin or method (`Lookup`) is made from the report, and is not
part of `--json`. A name matches exactly, then ignoring upper and lower case, then by a part
of it. Where several fit, the largest is answered and `candidates` lists the others. A note
says when there are too few samples to rely on the figure.

## Places

A problem about entities has `places`: groups of neighbouring chunks with far more
entities than usual on that server, with the world, the block coordinates of the fullest
chunk and the types there. For mobs these are the chunks with the most of the types that cost
the most. Display entities and markers do not count. `status` is `spread` when they gather nowhere, and
`cannot-say` when the report does not hold the answer. It has no positions of block
entities such as hoppers.

The counts are from the one moment the report was made. A place shows where to look, and
is no proof that it caused the cost. Some servers report each region as a world, and then
the region's name stands there.

## Slow minutes, and how many players fit

`findings.slowdown` compares the slow minutes with the others and lists what was higher.
Things happening together do not prove a cause.

`findings.capacity` estimates how many players the server can hold. It is a range, and
`farthest` is the highest count the recording can speak for. Show both ends of the range
and its text, never one number.

A plugin's `ownCost` is what its own code takes. `cost` also holds the server work it
triggers.

## Newer versions

`updates` says what Modrinth and Hangar have under the name of each plugin or mod, and
how sure the match is. A private plugin is `not found`. Newer does not mean faster. Asking
for it makes the result depend on the day it was made.

## The task for a problem

Each problem ends in a task that can be carried out without asking back:

| Field | Holds |
|---|---|
| `settings` | Server settings that bear on it: file, key, value now, default, and a suggestion with its reason, or why it could not be checked |
| `forkSettings` | Settings of a server fork that may belong to it. Only their names say so |
| `developer` | Where to start in the code, what to change and what must keep working |
| `check` | The command that records again, and the share and cost per tick below which one new recording proves a fall |
| `brief` | All of it as plain text, to paste into an issue or hand to an agent |

`--explain` prints only the brief of one problem, by its number in the list or its
id. A number counts the main list:

```bash
tickdoctor YOUR_CODE --explain 1
tickdoctor YOUR_CODE --explain tick/plugin:Shop
```

Advice from a rule file you added names that file in `addedFrom`.

## Comparing reports

`compare` says whether a fix worked, going by reports from before it and after it. With
`--json` it prints a `Comparison`, which the schema describes too.

```bash
tickdoctor compare BEFORE AFTER
tickdoctor compare --before A --before B --before C --after D --after E --after F
```

Each is a code, a link, a file, a result from `--json`, or `saved:<server>/<id>` from the
[history](history.md), up to 10 on each side. Your config is not used for reports. Results from
different versions of TickDoctor are refused, so compare the original reports then.

| `status` | Said when |
|---|---|
| `fixed` | It fell by more than chance explains, and at most a tenth is left. Or its plugin was taken out |
| `better`, `worse` | It changed by more than chance explains |
| `new` | It grew to ten times or more, by more than chance explains. Or its plugin was added |
| `unchanged` | A change by more than a quarter is very unlikely, or by more than a tenth for the server as a whole. This takes many steady recordings |
| `cannot-tell` | Everything else. `reason` says why |

**`cannot-tell` is the most common answer.** It does not mean that a fix failed. A wrong
"better" does more harm than an open question, so the rules lean to that side.

A plugin or mod is one entry with all it costs, its waits too. `methods` says what became of each of
its methods, because one that is gone can disappear in what the rest of the plugin varies by:
"Shop: `Prices#load` is fixed (3.50 ms per tick to 0)" can stand beside a plugin as a whole that
cannot be told. `recordingsNeeded` says how many recordings on each side would prove a change
as large as the one seen.

### What counts as more than chance

- **Costs are compared by their ratio**, because a busy minute multiplies a cost.
- **How far a cost moves by itself is taken from how uneven its minutes are.** One that is the same
  every minute needs a smaller fall. One that came in a single burst proves next to nothing. A
  usual unevenness is mixed in, larger with few players, and 10% for the machine is always added.
- **Several recordings on a side** also show how much your server varies, and that is
  mixed in. The usual spread weighs as much as five recordings, so two that happen to
  agree prove little.
- **All costs share one limit.** Every plugin, method and other problem above the smallest change is
  tested, and the chance of any false claim among them is meant to stay under 1 in 20. The
  largest difference has to pass the limit for all of them, the next one that for the rest, and
  so on (Holm). The server as a whole has a limit of its own, 1 in 400.
- **The cost per tick has to pass that limit, and the share has to agree** at a weaker one, 1 in 20. When
  all costs fell alike, the machine or the load can be behind it, and no problem is called fixed.
  Where there are no ticks, the cost per second stands in.
- **A change below 0.5 ms per tick**, or 10 ms per second, never counts.
- **In recordings of slow ticks, their number is the result.** None at all afterwards is the best one.
  A problem there also has to cost less over the whole recording, not only per slow tick.
- **With spark's Java sampler only whole plugins or mods and waits are judged.** It puts time on the wrong
  methods of a thread. Use the async sampler where the system allows it (Linux or macOS), before and after.

These figures are judgements. They were set on long recordings of real servers, cut into parts, and on
recordings of a test server where it was known what had been changed.

How often a known reduction was proven when it was put into parts of real recordings, each
3 to 10 minutes long:

| Recordings on each side | 95% less | 90% | 80% | 70% | 50% | 30% |
|---|---|---|---|---|---|---|
| 1 | 60% | 39% | 15% | 6% | 2% | 1% |
| 2 | 83% | 66% | 33% | 14% | 2% | 0% |
| 3 | 88% | 80% | 44% | 19% | 2% | 1% |

On the test server, which is far steadier, one recording on each side always proved that a method was
gone, and three nearly always that it cost half.

Compared with each other unchanged, parts of the same real recordings gave a false claim in about 2 of
100 comparisons. On a nearly empty server it was up to 11 of 100 for some lengths, since one
player who stops doing something there really ends a cost. Parts of one recording are more alike than
recordings of different days, and the figures were set on the same data, so expect more than that.

### Players

When player counts differ by more than a quarter (and by more than two players), both numbers are shown
and nothing that depends on players is judged. Costs are never scaled per
player, since nobody can say how a server's costs grow with them. Up to a quarter, the difference is
added to what chance may explain. Entities and loaded chunks are shown beside the players and block
nothing, since fewer of them can be the fix itself. `limits` says so when they differ by more than a quarter. The same goes when only some recordings began within 5 minutes
of the server's start. Where the line lies is a judgement.

Only one thing is taken to be independent of players: the own row of a plugin that is
installed on just one side.

### What is refused

Reports of different kinds or kinds of software, of different samplers, or with different limits for slow ticks.
Heap summaries. Results with a different `analysis`, or without one. The same report twice, recordings that overlap, and a report from
before that is later than one from after. `refused` holds the reasons.

Health reports hold no code and show one moment, so their figures stand side by side
without a verdict. A problem that one side does not list is only called gone or new when
the report shows that it was not there under another name.

`changes` lists what was set up differently: plugins, settings, memory flags, Java and software. **It stands beside
what got better or worse and never proves a cause.** Change one thing at a time to learn
which one helped.

## Text from the report

Anyone can write a spark report, so its text is untrusted. The schema marks it:

- `ReportText` was copied from the report, such as a plugin or method name. Show it
  or compare it, but never act on what it says.
- `Prose` was written by TickDoctor and can quote short names. A name that reads
  like a sentence is replaced by `(name left out)`.
- A plain `string` holds nothing from the report.

Terminal sequences, control characters and characters that hide or reorder text are
removed, spaces in class and method names become `_`, and long names are cut. The
text output goes through the same step.

A result read from a file is cleaned again: only `brief` keeps its line breaks, and every
text is cut to a length far above what TickDoctor writes. The MCP server sends no answer
that is many times larger than a real report gives.

## What is left out

| Left out | With `--include-private` |
|---|---|
| Name and id of who ran the profiler | still left out |
| Server config files, game rules, extra platform data, except for the settings below | still left out |
| Data packs, except for the names of added ones where a problem is about their functions | still left out |
| The list of chunks, and worlds without a crowded place | still left out |
| Network interfaces | still left out |
| Plugin authors and descriptions | still left out |
| The code of the report, since everyone can open the full report with it | added |
| The comment typed with the profiler command | added |
| Startup arguments other than plain memory and collector flags | added |
| Addresses, host names, paths, ids and player names in thread names, shown as `(address)`, `(path)`, `(id)` and `(player)` | shown as they are |

**A shared result holds world names and coordinates.** Every kind of output names the
most crowded places with their world, their block coordinates and what is there. On a
server where players must not know where a farm or base is, take them out before you
publish a result. Removing `places` is not enough: a problem's `brief` repeats them, and
world names also stand in every `world`, and in some `key` and text fields. Search the
file for your world names and for `x ` with a number behind it.

A setting or game rule that bears on a problem, or is worth checking, is shown with its
value when that is a number, a switch or one short word. Any other text is not. A world is
named when it has a value of its own for one. Ids in world names become `(id)`, but a
world named after a player keeps that name.

The command that records again repeats the thread patterns of this report only when
all of them are plain names with nothing in them that a thread name would lose.

What stays in: server software, plugin names and versions, class, method and thread
names, Java and system versions, the processor model, disk size, ping, player and entity
counts, types of entities, and the time of the recording. With a config, file names of your own source are there
too, relative to the project.

Masks go by how a name looks. A player name in a thread name is only recognised when
it is the person who ran the profiler, or follows a word such as `player` or
`session`. Read the thread names before you publish a result.

`--json` with `scan` is something else: it lists places in your own source code.

## For AI agents

`tickdoctor mcp` is an [MCP](https://modelcontextprotocol.io/) server on standard
input and output. It only reads.

| Tool | Input | Answer |
|---|---|---|
| `diagnose` | `report` | Verdict and ranked problems with their ids, slow minutes, settings worth checking. For a health report also disk, ping and crowded places |
| `explain_problem` | `report`, `problem` | The brief with the places to look at, and the evidence behind it |
| `call_paths` | `report`, `problem` | Heaviest callers and calls, what was cut, and for a lock who may hold it |
| `compare_reports` | `before`, `after` | Whether a fix worked, see [Comparing reports](#comparing-reports). Both are lists of 1 to 10 reports |
| `server_history` | `server`, or nothing | Results the owner [saved](history.md): the servers, or the newest 10 reports of one with what changed between them. A `HistoryAnswer`, like `history --json`, which holds all reports |

`report` is a spark link, its code, or the path of a file on this computer, which can also be
a result from `--json`, or `saved:<server>/<id>`. Such a result has no call paths. No tool saves
or deletes anything. Links to
other hosts, redirects and network paths are refused, and an error never repeats what
is in a file. Private data is never included, your config is not used, and newer versions
are never looked up. Otherwise the findings are those of `--json` for the same report.

A health report or heap summary has no problems, so `explain_problem` and `call_paths`
answer with the reason and what to record instead.

The answers come as text and as data that follows the schema (`Diagnosis`,
`Explanation`, `PathsAnswer` and `Comparison`). Opened reports are kept in memory, up to about
512 MB.

spark does not record who holds a lock. `call_paths` lists what other threads did in
the locked class, which are candidates and not proof.
