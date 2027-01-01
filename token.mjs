import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rootCertificates } from "node:tls";

const local = /^http:\/\/(127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function originOf(text, name) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name} has to be an address such as https://example.authzero.dev`);
  }
  if (url.protocol !== "https:" && !local.test(url.origin)) throw new Error(`${name} has to start with https://`);
  if (url.pathname !== "/" || url.search || url.hash || url.username) throw new Error(`${name} has to be an address without a path`);
  return url.origin;
}

async function answerOf(what, address, options) {
  let answer;
  try {
    answer = await fetch(address, { ...options, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new Error(`${what} did not answer: ${e.cause?.message ?? e.message}`);
  }
  const text = await answer.text();
  if (answer.ok) return text;
  let reason = "";
  try {
    const { error, error_description } = JSON.parse(text);
    reason = [error, error_description].filter((s) => typeof s === "string").join(": ");
  } catch {}
  throw new Error(`${what} answered ${answer.status}${reason && `, ${reason}`}`);
}

function parsed(what, text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} did not answer with JSON`);
  }
}

export async function run({ input, env, mask, output, note }) {
  const application = originOf(input("application"), "application");
  const client = input("client-id");
  const resource = input("resource");
  const proxy = input("proxy") && originOf(input("proxy"), "proxy");
  if (!client) throw new Error("client-id is missing");
  if (!resource && !proxy) throw new Error("name a resource, a proxy or both");
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new Error("GitHub gives this job no token. Add `permissions: { id-token: write }` to the workflow. A pull request from a fork never gets one");
  }

  const ask = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  ask.searchParams.set("audience", input("audience") || application);
  const given = await answerOf("GitHub", ask, { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` } });
  const platform = parsed("GitHub", given).value;
  mask(platform);

  const exchange = async (target, scope) => {
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      client_id: client,
      subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
      subject_token: platform,
      resource: target,
    });
    if (scope) body.set("scope", scope);
    const token = parsed("AuthZero", await answerOf("AuthZero", `${application}/oauth/token`, { method: "POST", body }));
    if (typeof token.access_token !== "string" || String(token.token_type).toLowerCase() !== "bearer") throw new Error("AuthZero answered without a Bearer token");
    mask(token.access_token);
    return token;
  };

  if (resource) {
    const token = await exchange(resource, input("scope"));
    output("access-token", token.access_token);
    output("expires-at", new Date(Date.now() + token.expires_in * 1000).toISOString());
    output("scope", token.scope ?? "");
    note(`Token for ${resource}, for ${token.expires_in} seconds${token.scope ? `, with ${token.scope}` : ""}`);
  }
  if (!proxy) return;

  const token = await exchange(`${application}/sandbox-proxy`);
  const address = new URL(proxy);
  address.username = "sandbox";
  address.password = token.access_token;
  const way = address.href.replace(/\/$/, "");
  const direct = [env.NO_PROXY, new URL(application).hostname].filter(Boolean).join(",");
  const settings = { HTTPS_PROXY: way, https_proxy: way, NO_PROXY: direct, no_proxy: direct, NODE_USE_ENV_PROXY: "1" };
  const authorities = await answerOf("AuthZero", `${application}/sandboxes/authorities`, { headers: { Authorization: `Bearer ${token.access_token}` } });
  if (authorities.includes("BEGIN CERTIFICATE")) {
    const file = join(env.RUNNER_TEMP, "authzero-authorities.pem");
    writeFileSync(file, `${rootCertificates.join("\n")}\n${authorities}`);
    for (const name of ["SSL_CERT_FILE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO", "REQUESTS_CA_BUNDLE", "NODE_EXTRA_CA_CERTS"]) settings[name] = file;
  }
  for (const [name, value] of Object.entries(settings)) appendFileSync(env.GITHUB_ENV, `${name}=${value}\n`);
  note(`The next steps leave through ${proxy}, for ${token.expires_in} seconds`);
}
