// Used by .github/workflows/release.yml.
//   check <tag>        fails unless every version number and the changelog match the tag
//   title              prints the title of the release
//   notes <installer>  prints its text
import { basename } from "node:path";
import config from "../src-tauri/tauri.conf.json";
import { version as packageVersion } from "../package.json";

const { productName, version } = config;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** What CHANGELOG.md says about this version. */
async function changes(): Promise<string> {
  const changelog = await Bun.file(`${import.meta.dir}/../CHANGELOG.md`).text();
  const section = changelog.split(/^## /m).find((part) => part.split("\n", 1)[0]?.trim() === version);
  const text = section?.slice(section.indexOf("\n")).trim();
  return text || fail(`CHANGELOG.md has no text under "## ${version}".`);
}

async function check(tag: string | undefined) {
  const cargo = await Bun.file(`${import.meta.dir}/../src-tauri/Cargo.toml`).text();
  const versions = {
    "the tag": tag?.replace(/^v/, ""),
    "package.json": packageVersion,
    "src-tauri/Cargo.toml": /^version = "(.+)"$/m.exec(cargo)?.[1],
  };
  for (const [place, found] of Object.entries(versions)) {
    if (found !== version) fail(`src-tauri/tauri.conf.json says ${version}, but ${place} says ${found}.`);
  }
  await changes();
}

async function notes(installer: string | undefined): Promise<string> {
  if (!installer) fail("Which installer?");
  const hash = new Bun.CryptoHasher("sha256").update(await Bun.file(installer).bytes()).digest("hex");
  return `${await changes()}

## Install
Download \`${basename(installer)}\` below and run it. It needs Windows 10 or 11 (64-bit), but no administrator rights. If you have an older version, install this over it; your settings are kept. That closes ${productName} and stops the commands it is running.

- The installer isn't signed, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**. Smart App Control, if it is on, may block it completely.

SHA-256: \`${hash}\``;
}

const [action, argument] = process.argv.slice(2);
if (action === "check") await check(argument);
else if (action === "title") console.log(`${productName} ${version}`);
else if (action === "notes") console.log(await notes(argument));
else fail("Use check, title or notes.");
