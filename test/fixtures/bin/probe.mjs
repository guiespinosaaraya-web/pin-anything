// A tiny program used by the capture tests. Its behavior is chosen by the first argument.
const [mode, ...rest] = process.argv.slice(2);
const readStdin = async () => {
  let s = "";
  for await (const c of process.stdin) s += c;
  return s;
};
switch (mode) {
  case "args":
    console.log(JSON.stringify(rest));
    break;
  case "stdin":
    process.stdout.write((await readStdin()).toUpperCase());
    break;
  case "env":
    console.log(rest.map((k) => `${k}=${process.env[k] ?? ""}`).join("\n"));
    break;
  case "fail":
    console.error("something broke");
    process.exit(3);
    break;
  case "hang":
    setInterval(() => {}, 1000);
    break;
  case "cwd":
    console.log(process.cwd().split(/[\\/]/).pop());
    break;
  default:
    console.log("probe ok");
}
