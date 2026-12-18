// Lets Node's built-in test runner load the app's TypeScript directly:
// maps the "@/..." alias to src/, adds the .ts extension imports leave out,
// and stubs "server-only" (a build-time marker, not runtime code).
// Used as: node --import ./tests/setup/register.mjs --test ...
import { register } from "node:module"

register("./resolve-hooks.mjs", import.meta.url)
