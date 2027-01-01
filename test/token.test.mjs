import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { originOf } from "../token.mjs";

const main = join(import.meta.dirname, "../main.mjs");
const pem = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
let server, origin, asked, answers, folder;

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const url = new URL(req.url, origin);
    asked.push({ path: url.pathname, query: url.searchParams, form: new URLSearchParams(body), authorization: req.headers.authorization });
    const [status, content] = answers[url.pathname];
    res.writeHead(status, status === 302 ? { Location: "/elsewhere" } : {}).end(typeof content === "string" ? content : JSON.stringify(content));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

beforeEach(() => {
  asked = [];
  answers = {
    "/github": [200, { value: "platform-token" }],
    "/oauth/token": [200, { access_token: "access-token-1", token_type: "Bearer", expires_in: 600, scope: "invoices:read" }],
    "/sandboxes/authorities": [200, pem],
  };
  folder = mkdtempSync(join(tmpdir(), "action-"));
  for (const name of ["env", "output"]) writeFileSync(join(folder, name), "");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function act(inputs, more = {}) {
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, RUNNER_TEMP: folder, GITHUB_ENV: join(folder, "env"), GITHUB_OUTPUT: join(folder, "output"),
    ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/github?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
    ...Object.fromEntries(Object.entries({ application: origin, "client-id": "nightly-agent", ...inputs }).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])), ...more,
  };
  const done = await promisify(execFile)(process.execPath, [main], { env }).catch((e) => e);
  const read = (name) => readFileSync(join(folder, name), "utf8");
  return { code: done.code ?? 0, log: done.stdout, output: read("output"), env: read("env") };
}

test("a job gets a token for an API", async () => {
  const { code, log, output, env } = await act({ resource: "https://api.example.com", scope: "invoices:read" });
  assert.equal(code, 0, log);
  assert.equal(asked[0].query.get("audience"), origin);
  assert.equal(asked[0].query.get("api-version"), "2.0");
  assert.equal(asked[0].authorization, "Bearer request-token");
  assert.deepEqual(Object.fromEntries(asked[1].form), {
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", client_id: "nightly-agent", subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
    subject_token: "platform-token", resource: "https://api.example.com", scope: "invoices:read",
  });
  assert.match(output, /access-token<<(\S+)\naccess-token-1\n\1\n/);
  assert.match(output, /expires-at<<(\S+)\n\d{4}-\d\d-\d\dT[\d:.]+Z\n\1\n/);
  assert.equal(env, "");
});

test("no token is in the log outside a mask", async () => {
  const { log } = await act({ resource: "https://api.example.com" });
  assert.ok(log.includes("::add-mask::platform-token") && log.includes("::add-mask::access-token-1"));
  assert.doesNotMatch(log.replaceAll(/^::add-mask::.*$/gm, ""), /platform-token|access-token-1|request-token/);
});

test("the next steps leave through the proxy", async () => {
  const { code, log, env, output } = await act({ proxy: "https://proxy.example.com:3128" }, { NO_PROXY: "10.0.0.1" });
  assert.equal(code, 0, log);
  assert.equal(asked[1].form.get("resource"), `${origin}/sandbox-proxy`);
  assert.match(env, /^HTTPS_PROXY=https:\/\/sandbox:access-token-1@proxy\.example\.com:3128$/m);
  assert.match(env, /^NO_PROXY=10\.0\.0\.1,127\.0\.0\.1$/m);
  const file = /^SSL_CERT_FILE=(.+)$/m.exec(env)[1];
  const certificates = readFileSync(file, "utf8");
  assert.ok(certificates.endsWith(pem) && certificates.split("BEGIN CERTIFICATE").length > 50);
  assert.equal(output, "");
});

test("without routes in Relay the certificates stay as they are", async () => {
  answers["/sandboxes/authorities"] = [200, ""];
  const { env } = await act({ proxy: "https://proxy.example.com" });
  assert.doesNotMatch(env, /SSL_CERT_FILE/);
});

for (const [name, change, inputs, more, wanted] of [
  ["a job without the permission says what is missing", {}, { resource: "https://api.example.com" }, { ACTIONS_ID_TOKEN_REQUEST_URL: "" }, /id-token: write/],
  ["a refusal of AuthZero is shown", { "/oauth/token": [400, { error: "invalid_grant", error_description: "the token is not accepted" }] }, { resource: "https://api.example.com" }, {}, /answered 400, invalid_grant: the token is not accepted/],
  ["a page that is not JSON is an error", { "/oauth/token": [200, "<html>"] }, { resource: "https://api.example.com" }, {}, /did not answer with JSON/],
  ["a redirect is not followed", { "/oauth/token": [302, ""] }, { resource: "https://api.example.com" }, {}, /did not answer/],
  ["nothing to do is an error", {}, {}, {}, /name a resource, a proxy or both/],
  ["plain http is refused", {}, { application: "http://application.example.com", resource: "x" }, {}, /has to start with https/],
]) {
  test(name, async () => {
    Object.assign(answers, change);
    const { code, log, output, env } = await act(inputs, more);
    assert.equal(code, 1);
    assert.match(log, wanted);
    assert.equal(output + env, "");
  });
}

test("an address of an application", () => {
  assert.equal(originOf("https://example.authzero.dev/", "application"), "https://example.authzero.dev");
  for (const text of ["", "example.authzero.dev", "https://example.authzero.dev/oauth", "https://a:b@example.authzero.dev", "http://127.0.0.1.example.com"]) assert.throws(() => originOf(text, "application"));
});
