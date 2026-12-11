// Build guard (OWASP LLM05): bot output must be rendered as text, never parsed as HTML.
// Fails the build if anyone adds innerHTML / dangerouslySetInnerHTML / outerHTML / insertAdjacentHTML / document.write.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BANNED = /\b(innerHTML|outerHTML|dangerouslySetInnerHTML|insertAdjacentHTML|document\.write)\b/;
const bad = [];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|jsx?)$/.test(name)) {
      readFileSync(p, "utf8").split("\n").forEach((line, i) => {
        if (BANNED.test(line) && !line.includes("no-innerhtml: allow")) bad.push(`${p}:${i + 1}: ${line.trim()}`);
      });
    }
  }
}
walk("src");
if (bad.length) {
  console.error("Unsafe HTML sink found (render text with textContent / JSX text instead):\n" + bad.join("\n"));
  process.exit(1);
}
console.log("no-innerhtml: OK");
