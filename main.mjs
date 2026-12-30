import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { run } from "./token.mjs";

const env = process.env;
const escaped = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

try {
  await run({
    env,
    input: (name) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim(),
    mask: (value) => console.log(`::add-mask::${escaped(value)}`),
    output: (name, value) => {
      const mark = randomUUID();
      appendFileSync(env.GITHUB_OUTPUT, `${name}<<${mark}\n${value}\n${mark}\n`);
    },
    note: (text) => console.log(text),
  });
} catch (e) {
  console.log(`::error title=AuthZero::${escaped(e.message)}`);
  process.exitCode = 1;
}
