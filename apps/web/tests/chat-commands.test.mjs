import assert from "node:assert/strict";
import test from "node:test";

const { chatCommand, commandHelp, CHAT_COMMANDS } = await import("../dist/src/chat-commands.js");

test("a goal is set, shown and cleared from the composer", () => {
  assert.deepEqual(chatCommand("/goal map the Penobscot channel"), { kind: "goal.set", text: "map the Penobscot channel" });
  assert.deepEqual(chatCommand("  /goal   map it  "), { kind: "goal.set", text: "map it" });
  assert.deepEqual(chatCommand("/goal"), { kind: "goal.show" });
  assert.deepEqual(chatCommand("/goal clear"), { kind: "goal.clear" });
  assert.deepEqual(chatCommand("/GOAL clear"), { kind: "goal.clear" }, "a command is a command in either case");
  assert.deepEqual(chatCommand("/goal\nmap it across two lines"), { kind: "goal.set", text: "map it across two lines" });
});

test("an ordinary message that happens to start with a slash is left alone", () => {
  // The composer must not refuse sentences: a leading slash is usually a path.
  assert.equal(chatCommand("/Users/example/survey.segy is missing a header"), null);
  assert.equal(chatCommand("/etc/hosts was edited — is that why the daemon is unreachable?"), null);
  assert.equal(chatCommand("/unknown thing"), null, "an unrecognised command is a message, not an error");
  assert.equal(chatCommand("what does /goal do?"), null, "a command is the whole line or nothing");
  assert.equal(chatCommand(""), null);
});

test("the help line names every command and what it does", () => {
  const help = commandHelp();
  assert.match(help, /\/goal <what this workspace is for>/);
  assert.match(help, /clear/);
  assert.equal(CHAT_COMMANDS.length, 3);
});
