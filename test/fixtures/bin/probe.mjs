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
  case "pwd":
    console.log(process.cwd());
    break;
  case "write": {
    const fs = await import("node:fs");
    fs.mkdirSync("out", { recursive: true });
    fs.writeFileSync("out/new.txt", "fresh\n");
    fs.appendFileSync("existing.txt", "more\n");
    fs.rmSync("gone.txt");
    fs.writeFileSync("image.bin", Buffer.from([0, 255, 1, 2]));
    if (fs.existsSync("node_modules")) fs.writeFileSync("node_modules/cache.txt", "x");
    break;
  }
  case "flood":
    process.stdout.write("x".repeat(Number(rest[0] ?? 1000)));
    break;
  default:
    console.log("probe ok");
}
