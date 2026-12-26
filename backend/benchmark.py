"""Measure fixed-step simulation cost without changing the physics timestep."""
import argparse
import cProfile
import json
import pstats
import time
from pathlib import Path

from app.physics.engine import DT, PhysicsEngine
from app.schemas import SimulationConfig, TrailerConfig


def measure(trailers: int, steps: int, sample_every: int = 1) -> dict:
    config = SimulationConfig(vehicle={"trailers": [TrailerConfig() for _ in range(trailers)]})
    world = PhysicsEngine(config)
    try:
        start = time.perf_counter()
        for i in range(steps):
            world.step(measure=i % sample_every == sample_every-1)
        elapsed = time.perf_counter() - start
        final=world._measure()
        return {"trailers": trailers, "steps": steps, "sample_every":sample_every,
                "final_position":final["poses"][0]["position"],"elapsed_s": round(elapsed, 4),
                "steps_per_s": round(steps / elapsed, 1), "realtime_factor": round(steps * DT / elapsed, 2)}
    finally:
        world.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--steps", type=int, default=240)
    parser.add_argument("--profile", action="store_true")
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--output")
    args = parser.parse_args()
    def run():
        return [measure(n, args.steps, interval) for n in (1, 2, 3)
                for interval in ((1,12) if args.compare else (12,))]
    if args.profile:
        profiler = cProfile.Profile()
        results = profiler.runcall(run)
        pstats.Stats(profiler).sort_stats("cumulative").print_stats(18)
    else:
        results = run()
    print(json.dumps(results, indent=2))
    if args.output: Path(args.output).write_text(json.dumps(results,indent=2),encoding="utf-8")
