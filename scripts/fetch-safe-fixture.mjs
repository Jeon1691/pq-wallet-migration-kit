import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
const temp=mkdtempSync(join(tmpdir(),"pqkit-safe-source-"));
try {
  const version="1.4.1";
  execFileSync(process.execPath,[join(dirname(process.execPath), "npm"),"pack","@safe-global/safe-contracts@"+version,"--ignore-scripts","--pack-destination",temp],{stdio:"pipe",timeout:45000});
  const archive=join(temp,"safe-global-safe-contracts-"+version+".tgz");
  const integrity=createHash("sha512").update(readFileSync(archive)).digest("base64");
  if (integrity!=="fP1jewywSwsIniM04NsqPyVRFKPMAuirC3ftA/TA4X3Zc5EnwQp/UCJUU2PL/37/z/jMo8UUaJ+pnFNWmMU7dQ==") throw new Error("Unexpected package integrity");
  const folder=new URL("../fixtures/safe/vendor/",import.meta.url);
  mkdirSync(folder,{recursive:true});
  for (const [name,path] of [
    ["Safe.json","package/build/artifacts/contracts/Safe.sol/Safe.json"],
    ["SafeProxy.json","package/build/artifacts/contracts/proxies/SafeProxy.sol/SafeProxy.json"],
    ["LICENSE","package/LICENSE"],
  ]) {
    writeFileSync(new URL(name,folder),execFileSync("/usr/bin/tar",["-xOzf",archive,path],{maxBuffer:8*1024*1024}));
  }
  console.log("Pinned Safe fixture acquired and package integrity checked");
} finally { rmSync(temp,{recursive:true,force:true}); }
