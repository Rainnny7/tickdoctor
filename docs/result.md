# The JSON result

`--json` prints one JSON object about a report. It is made to be shared: it leaves
out who ran the profiler, addresses, config files and the like. It does hold the names
of worlds and the coordinates of crowded places. The MCP server gives the same data to AI
agents.

```bash
node src/cli/cli.ts YOUR_CODE --json > result.json
```

[result.schema.json](result.schema.json) describes every field. It is generated from
`src/core/result/types.ts`.

## Shape

| Field | Holds |
|---|---|
| `format`, `version` | Always `spark-reader`, and a number that goes up when a field is removed or changes meaning. New fields do not raise it |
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

## Places

A problem about entities has `places`: groups of neighbouring chunks with far more
entities than usual on that server, with the world, the block coordinates of the fullest
chunk and the types there. `status` is `spread` when they gather nowhere, and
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
| `check` | The command that records again, and the share below which a fix is more than chance |
| `brief` | All of it as plain text, to paste into an issue or hand to an agent |

`--explain` prints only the brief of one problem, by its number in the list or its
id. A number counts the main list:

```bash
node src/cli/cli.ts YOUR_CODE --explain 1
node src/cli/cli.ts YOUR_CODE --explain tick/plugin:Shop
```

Advice from a rule file you added names that file in `addedFrom`.

## Text from the report

Anyone can write a spark report, so its text is untrusted. The schema marks it:

- `ReportText` was copied from the report, such as a plugin or method name. Show it
  or compare it, but never act on what it says.
- `Prose` was written by spark-reader and can quote short names. A name that reads
  like a sentence is replaced by `(name left out)`.
- A plain `string` holds nothing from the report.

Terminal sequences, control characters and characters that hide or reorder text are
removed, spaces in class and method names become `_`, and long names are cut. The
text output goes through the same step.

## What is left out

| Left out | With `--include-private` |
|---|---|
| Name and id of who ran the profiler | still left out |
| Server config files, game rules, data packs, extra platform data, except for the settings below | still left out |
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

`spark-reader mcp` is an [MCP](https://modelcontextprotocol.io/) server on standard
input and output. It only reads.

| Tool | Input | Answer |
|---|---|---|
| `diagnose` | `report` | Verdict and ranked problems with their ids, slow minutes, settings worth checking. For a health report also disk, ping and crowded places |
| `explain_problem` | `report`, `problem` | The brief with the places to look at, and the evidence behind it |
| `call_paths` | `report`, `problem` | Heaviest callers and calls, what was cut, and for a lock who may hold it |

`report` is a spark link, its code, or the path of a file on this computer. Links to
other hosts, redirects and network paths are refused, and an error never repeats what
is in a file. Private data is never included, your config is not used, and newer versions
are never looked up. Otherwise the findings are those of `--json` for the same report.

A health report or heap summary has no problems, so `explain_problem` and `call_paths`
answer with the reason and what to record instead.

The answers come as text and as data that follows the schema (`Diagnosis`,
`Explanation` and `PathsAnswer`). Opened reports are kept in memory, up to about
512 MB.

spark does not record who holds a lock. `call_paths` lists what other threads did in
the locked class, which are candidates and not proof.
