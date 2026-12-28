// What the shell demands of every line of JavaScript the plugin runs, checked
// on the source: the engine and logic/ are pure, and stay inside what Qt's
// JavaScript engine can run without taking the shell down.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const files = ["engine", "logic"].flatMap((dir) =>
  readdirSync(join(root, dir)).filter((name) => name.endsWith(".mjs")).map((name) => dir + "/" + name))

// Comments and strings say what they like.
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
}

function offenders(pattern) {
  return files.filter((file) => pattern.test(code(readFileSync(join(root, file), "utf8"))))
}

test("there is something to check", () => {
  assert.ok(files.includes("engine/solver.mjs") && files.includes("logic/session.mjs"))
  assert.ok(files.length >= 10)
})

test("no weak collections: a WeakMap in the solver crashed Qt 6.12, and the shell with it", () => {
  assert.deepEqual(offenders(/\bWeak(Map|Set|Ref)\b|\bFinalizationRegistry\b/), [])
})

test("no object spread or rest: Qt's engine cannot parse it", () => {
  // `{ ...x` and `, ...x }` outside a call or an array.
  assert.deepEqual(offenders(/\{\s*\.\.\.[A-Za-z_$(]|,\s*\.\.\.[A-Za-z_$][\w$.\[\]]*\s*\}/), [])
})

test("every catch names what it caught: Qt's engine cannot parse one that does not", () => {
  assert.deepEqual(offenders(/\bcatch\s*\{/), [])
})

test("modules import .mjs, which is the only spelling QML treats as a module", () => {
  assert.deepEqual(files.filter((file) => /from\s+["']\.[^"']*\.js["']/.test(readFileSync(join(root, file), "utf8"))), [])
})

test("pure: no browser, no timers, no clock, no unseeded randomness", () => {
  const banned = /\b(document|window|navigator|localStorage|fetch|XMLHttpRequest|setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\b|Math\.random|Date\.now|performance\.now|new Date\b/
  assert.deepEqual(offenders(banned), [])
})

test("only the worker talks to the shell", () => {
  assert.deepEqual(offenders(/\bWorkerScript\b|\bQt\./), ["engine/gen-worker.mjs"])
})
