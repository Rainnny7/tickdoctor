# How to record a good report

The result can only be as good as the report. Record **while the problem is happening**, with
the players and the load that cause it. A report from a quiet hour shows what a quiet hour costs.

## Which command

Run these in game or in the console. Newer Paper servers have spark built in; otherwise install
it from [spark.lucko.me](https://spark.lucko.me/download).

| Problem | Commands |
|---|---|
| Lag right now | `/spark profiler start --timeout 600` then `/spark health upload` |
| Lag that already happened | `/spark profiler stop` while spark's background profiler is running |
| Lag spikes | `/spark tickmonitor --threshold-tick 100` to confirm them, then `/spark profiler start --only-ticks-over 100 --timeout 900` |
| Memory or garbage collection | `/spark profiler start --alloc --thread * --timeout 600` |
| Suspected memory leak | `/spark profiler start --alloc --alloc-live-only --thread * --timeout 600`, then `/spark heapsummary` (pauses the server) |
| Velocity | `/sparkv profiler start --timeout 600 --not-combined` |
| BungeeCord, Waterfall | `/sparkb profiler start --timeout 600 --not-combined` |

When the time is up, spark prints a link. That link, or the code at its end, is all TickDoctor needs.

## How to get the file

A link or its code is enough. To keep the report, or to use it without a connection, download it:

- **In the browser:** open the link and use the download button of the spark viewer, which saves the
  raw data as a `.sparkprofile`, `.sparkheap` or `.sparkhealth` file.
- **On the command line:** `curl -L -o lag.sparkprofile https://spark-usercontent.lucko.me/YOUR_CODE`
- **Straight from the server:** add `--save-to-file` to `/spark profiler stop`. Nothing is uploaded,
  and the file is in the folder of spark on the server.

Give TickDoctor the path of the file in place of the link: `tickdoctor lag.sparkprofile`.

## What makes it better

- **Ten minutes or more.** Under about 500 samples of work nothing is ranked, and a longer
  recording also shows which minutes were worse than others.
- **Steady lag and spikes need different recordings.** In a normal one, a spike of half a second
  drowns in ten minutes of ordinary ticks. `--only-ticks-over` keeps only the slow ticks. Pick a
  number just above your normal tick time.
- **Add `--thread *`** when you suspect the background work or networking of a plugin. Without
  it only the thread that runs the tick is recorded.
- **On a proxy, use `--not-combined`.** Otherwise one full network thread can hide in the average of all.
- **Linux or macOS records more.** On Windows spark uses its Java sampler, which cannot see garbage
  collection or the system, does not support `--alloc`, and shows a thread that queues for a lock as if it were working.
- **A health report shows whether** there is a problem, **a profile shows why**.
- **Several servers behind a proxy** each need a report of their own.

To record a good one:

1. Wait until the problem is there, with the usual number of players.
2. Run the command of the table above and let it finish. Do not restart or reload the server.
3. Write down when it felt bad. The times in the output are in UTC, and `--at 21:04` shows one minute.

## Before and after a fix

Record before you change anything, then again after it, at about the same time of day and with
about as many players. One report on each side only proves that a cost is nearly gone. Three or
more on each side prove smaller changes. Change one thing at a time, or nobody can say which one helped.

## Before you share a link

Whoever has a spark link can read everything in that report: plugin names, server settings,
startup arguments and names of worlds. A profile can also hold the name of who recorded it.
TickDoctor's own output leaves most of that out, but it does show world names and the
coordinates of crowded places.

spark deletes reports after a while. Download the ones you want to keep, for comparisons later.
