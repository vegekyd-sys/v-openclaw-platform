import fs from "node:fs/promises";
import path from "node:path";

export class JsonStateStore {
  constructor(statePath) {
    if (typeof statePath !== "string" || !statePath) {
      throw new TypeError("statePath is required");
    }
    this.statePath = statePath;
  }

  async load() {
    try {
      return JSON.parse(await fs.readFile(this.statePath, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async save(state) {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      await fs.rename(temporaryPath, this.statePath);
      await fs.chmod(this.statePath, 0o600);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
  }
}
