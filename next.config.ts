import type { NextConfig } from "next";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Lets `next dev` resolve Cloudflare bindings if any are added later;
// no-op for plain env-var usage.
initOpenNextCloudflareForDev();

/**
 * One id per version of the code, so a tab left open across a deploy is noticed: Next tags every navigation
 * request with the id its page was built with, and when the server's differs it loads the next page in full
 * instead of asking for files the new build no longer has (which showed as failed /_next/static/chunks/...
 * requests and stuck navigation after each deploy).
 *
 * The id is the commit, plus a fingerprint of any uncommitted changes. It must come out the same every time
 * this file is read for the same code: the server reads it again when it starts, and a time-based id made
 * every navigation look like a new deploy, so every click reloaded the page.
 */
function codeVersion(): string {
  const git = (args: string) => execSync(`git ${args}`, { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).toString();
  try {
    const sha = git("rev-parse --short HEAD").trim();
    const diff = git("diff HEAD");
    return diff ? `${sha}-${createHash("sha256").update(diff).digest("hex").slice(0, 8)}` : sha;
  } catch {
    return "nogit"; // a copy without git history: one id, so no skew detection, and no false reloads either
  }
}

const nextConfig: NextConfig = {
  deploymentId: codeVersion(),
};

export default nextConfig;
