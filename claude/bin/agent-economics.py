#!/usr/bin/env python3
"""Measure what delegating to subagents costs, and what it saves.

Every subagent writes its own transcript under
<project>/<session>/subagents/agent-*.jsonl with real usage objects, so both
sides of the trade are measurable locally:

  cost    the subagent's own token spend
  saving  material the agent read that never landed in the parent, priced at
          the parent's cache-read rate for every parent request that followed

Emits one row per day. Append to a CSV and the time series builds itself.
"""

import argparse
import csv
import json
import os
import statistics
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

PROJECTS = Path.home() / ".claude" / "projects"

# dollars per million tokens: input, output, cache read, 5m write, 1h write
RATES = {
    "claude-opus-5": (5.0, 25.0, 0.50, 6.25, 10.0),
    "claude-opus-5-5": (5.0, 25.0, 0.50, 6.25, 10.0),
    "claude-sonnet-5": (2.0, 10.0, 0.20, 2.50, 4.0),
    "claude-sonnet-5-5": (2.0, 10.0, 0.20, 2.50, 4.0),
    "claude-haiku-5-5": (1.0, 5.0, 0.10, 1.25, 2.0),
}
PARENT_READ_RATE = RATES["claude-opus-5"][2] / 1e6


def norm(model):
    """Strip harness alias suffixes like [1m]; they are not separate models."""
    return (model or "").split("[")[0].strip()


def price(model, u):
    r = RATES.get(norm(model))
    if not r:
        return None
    cin, cout, cread, cw5, cw1h = r
    cc = u.get("cache_creation") or {}
    if cc:
        w5 = cc.get("ephemeral_5m_input_tokens", 0)
        w1h = cc.get("ephemeral_1h_input_tokens", 0)
    else:
        w5, w1h = u.get("cache_creation_input_tokens", 0), 0
    return (
        u.get("input_tokens", 0) * cin
        + u.get("output_tokens", 0) * cout
        + u.get("cache_read_input_tokens", 0) * cread
        + w5 * cw5
        + w1h * cw1h
    ) / 1e6


def context_size(u):
    return (
        u.get("input_tokens", 0)
        + u.get("cache_read_input_tokens", 0)
        + u.get("cache_creation_input_tokens", 0)
    )


def turns(path, seen):
    """Yield (timestamp, model, usage) per unique API response.

    One response is written as several records sharing a message.id, so
    deduping on that id is required or every number inflates ~1.9x.
    """
    try:
        lines = path.read_text(errors="replace").splitlines()
    except OSError:
        return
    for line in lines:
        try:
            d = json.loads(line)
        except ValueError:
            continue
        m = d.get("message")
        if not isinstance(m, dict):
            continue
        u = m.get("usage")
        mid = m.get("id")
        if not u or not mid or mid in seen:
            continue
        seen.add(mid)
        ts = d.get("timestamp")
        when = None
        if ts:
            try:
                when = datetime.fromisoformat(ts.replace("Z", "+00:00"))
            except ValueError:
                pass
        yield when, m.get("model"), u


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", help="YYYY-MM-DD, default all history")
    ap.add_argument("--csv", help="append daily rows to this file")
    ap.add_argument("--quiet", action="store_true", help="csv only, no report")
    args = ap.parse_args()

    cutoff = None
    if args.since:
        cutoff = datetime.strptime(args.since, "%Y-%m-%d").replace(tzinfo=timezone.utc)

    days = defaultdict(
        lambda: {
            "parent_cost": 0.0,
            "parent_reqs": 0,
            "agent_cost": 0.0,
            "spawns": 0,
            "saved": 0.0,
            "ctx": [],
            "unpriced": set(),
        }
    )
    seen = set()

    for session in PROJECTS.glob("*/*.jsonl"):
        sub_dir = session.parent / session.stem / "subagents"
        parent_times = []

        for when, model, u in turns(session, seen):
            if not when or (cutoff and when < cutoff):
                continue
            day = days[when.date().isoformat()]
            c = price(model, u)
            if c is None:
                day["unpriced"].add(norm(model))
                continue
            day["parent_cost"] += c
            day["parent_reqs"] += 1
            day["ctx"].append(context_size(u))
            parent_times.append(when)

        if not sub_dir.is_dir():
            continue
        parent_times.sort()

        for agent in sorted(sub_dir.glob("agent-*.jsonl")):
            rows = [
                (w, m, u)
                for w, m, u in turns(agent, seen)
                if w and not (cutoff and w < cutoff)
            ]
            if not rows:
                continue
            started = rows[0][0]
            day = days[started.date().isoformat()]
            day["spawns"] += 1

            writes = []
            final_out = 0
            for when, model, u in rows:
                c = price(model, u)
                if c is None:
                    day["unpriced"].add(norm(model))
                    continue
                day["agent_cost"] += c
                writes.append(u.get("cache_creation_input_tokens", 0))
                final_out = u.get("output_tokens", 0)

            # Material the parent never had to carry: everything the agent wrote
            # into its context after its own startup floor, less the answer it
            # handed back (which the parent does carry).
            kept_out = max(sum(writes[1:]) - final_out, 0)
            after = sum(1 for t in parent_times if t > started)
            day["saved"] += kept_out * PARENT_READ_RATE * after

    if not days:
        print("no transcripts in range", file=sys.stderr)
        return 1

    rows = []
    for date in sorted(days):
        d = days[date]
        rows.append(
            {
                "date": date,
                "parent_reqs": d["parent_reqs"],
                "median_ctx": int(statistics.median(d["ctx"])) if d["ctx"] else 0,
                "spawns": d["spawns"],
                "parent_cost": round(d["parent_cost"], 2),
                "agent_cost": round(d["agent_cost"], 2),
                "total_cost": round(d["parent_cost"] + d["agent_cost"], 2),
                "est_saved": round(d["saved"], 2),
                "cost_per_spawn": round(d["agent_cost"] / d["spawns"], 2)
                if d["spawns"]
                else 0,
            }
        )

    if args.csv:
        path = Path(args.csv).expanduser()
        new = not path.exists()
        with path.open("a", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0]))
            if new:
                w.writeheader()
            existing = set()
            if not new:
                with path.open() as r:
                    existing = {x.get("date") for x in csv.DictReader(r)}
            for row in rows:
                if row["date"] not in existing:
                    w.writerow(row)

    if args.quiet:
        return 0

    hdr = f"{'date':<12}{'reqs':>6}{'medctx':>9}{'spawns':>8}{'parent$':>10}{'agent$':>9}{'total$':>9}{'saved$':>9}{'$/spawn':>9}"
    print(hdr)
    print("-" * len(hdr))
    for r in rows:
        print(
            f"{r['date']:<12}{r['parent_reqs']:>6}{r['median_ctx']:>9,}{r['spawns']:>8}"
            f"{r['parent_cost']:>10.2f}{r['agent_cost']:>9.2f}{r['total_cost']:>9.2f}"
            f"{r['est_saved']:>9.2f}{r['cost_per_spawn']:>9.2f}"
        )

    tc = sum(r["total_cost"] for r in rows)
    ac = sum(r["agent_cost"] for r in rows)
    sv = sum(r["est_saved"] for r in rows)
    sp = sum(r["spawns"] for r in rows)
    print("-" * len(hdr))
    print(f"total {tc:.2f}  agents {ac:.2f} over {sp} spawns  est saved {sv:.2f}")
    if sp:
        print(f"per spawn: cost {ac/sp:.2f}, est saving {sv/sp:.2f}")
    unpriced = set().union(*(d["unpriced"] for d in days.values()))
    if unpriced:
        print(f"unpriced models skipped: {', '.join(sorted(unpriced))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
