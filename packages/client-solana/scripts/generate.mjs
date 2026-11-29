// Regenerates src/generated from the Anchor IDL. Run after `anchor build`:
//   pnpm --filter @priceland/client-solana gen
// The IDL is copied from target/idl/priceland.json when present and committed as idl.json,
// so the client can be regenerated (and drift-checked in CI) without a Solana toolchain.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFromRoot } from "codama";
import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const built = join(pkgDir, "../../target/idl/priceland.json");
const idlPath = join(pkgDir, "idl.json");
if (existsSync(built)) copyFileSync(built, idlPath);

const idl = JSON.parse(readFileSync(idlPath, "utf8"));

// Accounts the program creates by hand are missing from Anchor's IDL (see
// programs/priceland/tests/export_idl_accounts.rs). Merge the definitions Anchor exported for them.
const extraPath = join(pkgDir, "idl-accounts.json");
if (existsSync(extraPath)) {
  const shortName = (n) => n.split("::").pop();
  idl.accounts ??= [];
  idl.types ??= [];
  for (const { account, type } of JSON.parse(readFileSync(extraPath, "utf8"))) {
    const name = shortName(account.name);
    if (idl.accounts.some((a) => a.name === name)) continue;
    idl.accounts.push({ name, discriminator: account.discriminator });
    idl.types.push({ ...type, name });
  }
}
const codama = createFromRoot(rootNodeFromAnchor(idl));
await codama.accept(
  renderVisitor(pkgDir, {
    importExtension: "js",
    syncPackageJson: false,
    deleteFolderBeforeRendering: true,
  }),
);
console.log(`generated client for program ${idl.address} into src/generated`);
