/**
 * Local harness: loads the extension with a fake `pi`, so the timer tool can be
 * driven without a model or a TUI.
 *
 *   node run.mjs                 list, set two timers, list again
 *   node run.mjs --wait          ...and wait for one to fire
 *   node run.mjs cancel <id>     cancel by id
 *   node run.mjs at <iso>        try an absolute time
 *   node run.mjs bad <text>      try a malformed duration
 */

const { default: extension } = await import("./index.ts");

const messages = [];
let woke;
const fired = new Promise((resolve) => {
  woke = resolve;
});
const pi = {
  registerTool(tool) {
    pi.tool = tool;
  },
  sendMessage(message, options) {
    messages.push({ message, options });
    console.log(`\n[fire] display=${message.display} ${options?.deliverAs} triggerTurn=${options?.triggerTurn}`);
    console.log(message.content);
    woke();
  },
};

extension(pi);
if (!pi.tool) throw new Error("extension registered no tool");

const run = async (args) => {
  const result = await pi.tool.execute("call", args, undefined, undefined, { cwd: process.cwd() });
  const text = result.content.map((part) => part.text).join("\n");
  console.log(`${JSON.stringify(args)}\n  -> ${result.isError ? "ERROR " : ""}${text}`);
  return text;
};

const argv = process.argv.slice(2);

if (argv[0] === "bad" || argv[0] === "at" || argv[0] === "cancel") {
  if (argv[0] === "bad") await run({ action: "set", after: argv.slice(1).join(" ") });
  if (argv[0] === "at") await run({ action: "set", at: argv.slice(1).join(" ") });
  if (argv[0] === "cancel") await run({ action: "cancel", id: argv[1] });
  await run({ action: "list" });
  process.exitCode = 0;
} else {
  await run({ action: "list" });
  await run({ action: "set", after: "2s", name: "short one" });
  await run({ action: "set", after: "1h30m", name: "long one" });
  await run({ action: "list" });

  if (argv.includes("--wait")) {
    console.log("--- waiting for the two-second timer ---");
    // Deliberately ref'd: the extension unrefs its timers so they cannot hold a
    // `pi -p` run open, which means the harness needs a live handle of its own.
    const cap = new Promise((resolve) => setTimeout(resolve, 10000));
    await Promise.race([fired, cap]);
    if (messages.length === 0) {
      console.log("NO WAKE — timer never fired");
      process.exitCode = 1;
    }
  }
}
