"""Lease, complete, and replay a local work item without a model provider."""

from pathlib import Path
from tempfile import TemporaryDirectory

from imbra.runtime import AgentDescriptor, SQLiteCoordinator, WorkItem


def main() -> None:
    with TemporaryDirectory() as directory:
        coordinator = SQLiteCoordinator(Path(directory) / "work.db")
        coordinator.register_agent(
            AgentDescriptor(
                agent_id="arithmetic-worker",
                system="local",
                protocol_versions=("1.0.0",),
                capabilities=("arithmetic.add",),
            )
        )
        work_id = coordinator.submit(
            WorkItem(
                work_id="addition",
                problem_ref="problem:add-two-integers",
                program_ref="program:addition",
                node_id="add",
                payload={"left": 19, "right": 23},
                required_capabilities=("arithmetic.add",),
            )
        )
        lease = coordinator.acquire("arithmetic-worker")
        if lease is None:
            raise RuntimeError("The coordinator did not lease the addition task.")

        inputs = lease.work.payload
        coordinator.complete(
            lease.lease_id, lease.agent_id, {"sum": inputs["left"] + inputs["right"]}
        )
        result = coordinator.replay(work_id)
        print(f"{result.state.value}: {result.result}")


if __name__ == "__main__":
    main()
