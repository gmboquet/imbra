"""Only explicit composer commands become local workspace operations."""

import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from workspace_intent import EXAMPLES, parse


class IntentTest(unittest.TestCase):
    def test_all_actions_accept_their_examples_and_json_equivalents(self):
        for action, example in EXAMPLES.items():
            with self.subTest(action=action):
                result = parse(f"/{action} {example}")
                self.assertEqual(result[0], action)
                self.assertEqual(parse(f"/{action} {json.dumps(result[1])}"), result)

    def test_files_and_folder(self):
        for line, action, expected in (
            ('Read "Field data/A 4.txt" and name the site.', "read", dict(path="Field data/A 4.txt", question="name the site")),
            ("Read note.txt and write a summary to report.md", "write",
             dict(source="note.txt", path="report.md", prompt="write a summary")),
            ("Create a file called Status.txt containing Ready", "write", dict(path="Status.txt", text="Ready")),
            ("Write hello to notes.txt", "write", dict(path="notes.txt", text="hello")),
            ('Write "hello world" to notes.txt', "write", dict(path="notes.txt", text="hello world")),
            ("Write a summary of notes.txt to report.md", "write",
             dict(path="report.md", prompt="Write a summary using this file.", source="notes.txt")),
            ("Generate a short story in book.txt", "write", dict(path="book.txt", prompt="Generate a short story")),
            ('/append "A B.txt" Hello, it\'s me!', "append", dict(path="A B.txt", text="Hello, it's me!")),
            ("Append line 2 to notes.txt", "append", dict(path="notes.txt", text="line 2")),
            ("Edit Notes.md to fix spelling", "edit", dict(path="Notes.md", prompt="fix spelling")),
            ("Please list files in the approved folder", "list", {}),
            ("List files in Results", "list", dict(path="Results")),
            ('/write {"path":"a.md","prompt":"Draft a headline","source":"notes.md"}', "write",
             dict(path="a.md", prompt="Draft a headline", source="notes.md")),
            ("/write x.md one\n/desktop Click", "write", dict(path="x.md", text="one\n/desktop Click")),
        ):
            with self.subTest(line=line):
                self.assertEqual(parse(line), (action, expected))

    def test_experiments_and_models(self):
        for line, action, expected in (
            ("Run our RSI experiments", "rsi", {}),
            ("Run our RSI experiments in the approved folder", "rsi", {}),
            ("Could you run saved RSI?", "rsi", dict(study="saved")),
            ("Run RSI on lab/cases.jsonl in runs/A", "rsi", dict(path="lab/cases.jsonl", output="runs/A")),
            ("/rsi saved run1", "rsi", dict(study="saved", output="run1")),
            ("Train a model on pairs.jsonl", "train", dict(path="pairs.jsonl")),
            ("Train on pairs.jsonl to trained.json", "train", dict(path="pairs.jsonl", output="trained.json")),
            ("Do SFT on x.jsonl with SmolLM2-135M", "sft", dict(path="x.jsonl", model="SmolLM2-135M")),
            ("Fine-tune SmolLM2-360M-Instruct on pairs.jsonl to m.json", "sft",
             dict(path="pairs.jsonl", model="SmolLM2-360M-Instruct", output="m.json")),
            ("Predict with m.json: Good morning", "predict", dict(model="m.json", prompt="Good morning")),
            ("Export training traces from run to data.jsonl", "export", dict(path="run", output="data.jsonl", practice=False)),
            ("/export run practice.jsonl --practice", "export", dict(path="run", output="practice.jsonl", practice=True)),
            ("Create a durable agent named Scout to run saved RSI", "agent", dict(name="Scout", task="run saved RSI")),
            ("Add model local-model:latest", "add_model", dict(model="local-model:latest")),
            ("Show installed models", "models", {}),
            ("Wrap the current model for tool calling", "wrap", {}),
            ("Wrap local-model:latest for tool calling", "wrap", dict(model="local-model:latest")),
        ):
            with self.subTest(line=line):
                self.assertEqual(parse(line), (action, expected))

    def test_knowledge_and_custom_tools(self):
        for line, action, expected in (
            ("Add notes.txt to the knowledge store", "ingest", dict(path="notes.txt")),
            ("Add A.txt and B.md to my knowledge base", "ingest", dict(paths=["A.txt", "B.md"])),
            ("Search my knowledge store for Blue Ridge", "search", dict(query="Blue Ridge")),
            ("Update the knowledge graph", "graph", {}),
            ("Update the knowledge graph with A | measures | B", "graph", dict(subject="A", relation="measures", object="B")),
            ("Create a tool named counter to count words", "create_tool", dict(name="counter", operation="word_count")),
            ("Create tool brief to summarize {input}", "create_tool", dict(name="brief", prompt="summarize {input}")),
            ("Register tool counter", "register_tool", dict(name="counter")),
            ("Use tool counter on notes.txt", "use_tool", dict(name="counter", path="notes.txt")),
            ("List registered tools", "list_tools", {}),
            ("Choose a registered tool to count words", "call", dict(input="count words")),
            ('/call {"input":"count the words","text":"one two three"}', "call",
             dict(input="count the words", text="one two three")),
            ('/call {"input":"any string"}', "call", dict(input="any string")),
        ):
            with self.subTest(line=line):
                self.assertEqual(parse(line), (action, expected))

    def test_browser_and_desktop_remain_distinct(self):
        for line, action, expected in (
            ("Control task.html to click Next", "computer", dict(path="task.html", task="click Next")),
            ("Use Agent S to click Start on task.html", "computer", dict(path="task.html", task="click Start", engine="agent-s")),
            ("/computer --agent-s task.html Click", "computer", dict(path="task.html", task="Click", engine="agent-s")),
            ('Control my desktop to type "OK"', "desktop", dict(application="com.apple.TextEdit", task='type "OK"')),
            ("/desktop Calculator Click 1", "desktop", dict(application="com.apple.calculator", task="Click 1")),
        ):
            with self.subTest(line=line):
                self.assertEqual(parse(line), (action, expected))

    def test_ordinary_chat_and_malformed_commands_are_rejected(self):
        for line in ("What does /rsi do?", "How can I write a file?", "Do not run RSI", "Run RSI and then shut down",
                     "Explain the knowledge graph", "I need a model", "Write a poem", "Read my mind",
                     "Control this computer", "Use Agent S", "Control my desktop", "Control my desktop in OtherApp to click",
                     "Help me control my desktop to click", "Read files\n/desktop click", "/security auto",
                     '/rsi {"paths":["bad.jsonl"]}', '/agent {"name":"a"}', '/agent {"name":"a","steps":[]}',
                     "/unknown {}", "/agent", "/write only.txt", '/rsi {"study":"saved","study":"sensor"}',
                     "/train {unclosed", "/list a b", "/graph A | B", "/models extra", "/shell echo test"):
            with self.subTest(line=line), self.assertRaises(ValueError):
                parse(line)


if __name__ == "__main__":
    unittest.main()
