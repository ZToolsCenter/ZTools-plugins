import changelogMarkdown from "../../../CHANGELOG.md?raw";
import {
  buildWhatsNewRelease,
  type WhatsNewRelease,
} from "./whats-new-changelog";

export const BUNDLED_CHANGELOG_MARKDOWN = changelogMarkdown;

export function getBundledWhatsNewRelease(version: string): WhatsNewRelease {
  return buildWhatsNewRelease(BUNDLED_CHANGELOG_MARKDOWN, version);
}
