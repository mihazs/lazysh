import type {Lift} from './agentDialogLift';

/** Folder trust has a fixed pair of choices but an arbitrarily wrapped warning, not a
 * generic list. Never shorten that warning, infer a hidden choice or lift a clipped
 * title. These profiles match the full recorded first-run prompts. */
type Profile = Readonly<{
  title: string;
  footer: string;
  choices: readonly [string, string];
  rows: readonly [RegExp, RegExp];
  complete: (body: readonly string[], before: readonly string[]) => boolean;
}>;

const ruleRow = /^[─▔]{20,}$/;
const claudeSafety = "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first.";
const claudeCapability = "Claude Code'll be able to read, edit, and execute files here.";
const codexSafety = 'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.';
const codexCapability = 'Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved.';
const claudeChoices = {
  choices: ['No, exit', 'Yes, I trust this folder'],
  rows: [/^ (❯ |  )No, exit$/, /^ (❯ |  )Yes, I trust this folder$/],
} as const;
const profiles: Record<'claude' | 'codex', readonly Profile[]> = {
  claude: [{
    title: 'Accessing workspace:', footer: 'Enter to confirm · Esc to cancel',
    ...claudeChoices,
    complete: (body, before) => {
      const text = body.join(' '), safetyAt = body.findIndex(row => row.startsWith('Quick safety check:'));
      return ruleRow.test(before.at(-1)?.trim() ?? '') && safetyAt > 0 &&
        text.includes(claudeSafety) && text.includes(claudeCapability) && body.at(-1) === 'Security guide';
    },
  }, {
    // 2.1.354: the folder under a bar, one warning sentence and a link (its address is left out on a narrow pane).
    title: 'Trust this folder?', footer: 'enter to confirm · esc to cancel',
    ...claudeChoices,
    complete: (body, before) => ruleRow.test(before.at(-1)?.trim() ?? '') && body[0]?.startsWith('│ ') &&
      /^│ .+?(?: │ .+?)* Files here can run code without asking\. Learn more(?:: https:\/\/code\.claude\.com\/docs\/en\/permissions)?$/.test(body.join(' ')),
  }],
  codex: [{
    title: 'Folder access', footer: 'enter continue · esc back · ^c quit',
    choices: ['Trust and continue', 'Back to Agent Command Center'],
    rows: [/^(› |  )1\. Trust and continue$/, /^(› |  )2\. Back to Agent Command Center$/],
    complete: body => {
      const text = body.join(' '), safetyAt = body.findIndex(row => row.startsWith('Trust this folder?'));
      return safetyAt > 0 && text.includes(codexSafety) && text.endsWith(codexCapability);
    },
  }],
};

// tmux's ordinary status row is outside the pane. Do not accept arbitrary output after a trust footer.
const tmuxStatus = /^\s*\[[^\]]+\]\s+\d+:[^\s]+.*"[^"]+"\s+\d\d:\d\d\s+\d\d-\w{3}-\d\d$/;
const bounds = {rows: 48, bytes: 16 * 1024, line: 2000};

/** The first wording that reads the screen whole; a screen only one of them recognizes stays `unliftable`. */
export function liftFolderTrust(agent: keyof typeof profiles, screen: readonly string[]): Lift | undefined {
  const lifted = profiles[agent].map(profile => liftProfile(profile, screen));
  return lifted.find(lift => lift?.kind === 'dialog') ?? lifted.find(lift => lift);
}

function liftProfile(profile: Profile, screen: readonly string[]): Lift | undefined {
  const lines = screen.map(line => line.trimEnd());
  const nonempty = lines.flatMap((line, index) => line ? [index] : []);
  if (tmuxStatus.test(lines[nonempty.at(-1) ?? -1] ?? '')) nonempty.pop();
  const footer = nonempty.at(-1) ?? -1;
  const title = nonempty.filter(index => lines[index].trim() === profile.title).at(-1) ?? -1;
  const recent = nonempty.slice(-4);
  const distinctive = profile.choices[1];
  const candidate = recent.some(index => lines[index].trim().endsWith(distinctive));
  if (!candidate && (title < 0 || footer - title >= bounds.rows || lines.slice(title + 1).some(row => ruleRow.test(row.trim())))) return undefined;
  const failed: Lift = {kind: 'unliftable'};
  // A pane narrower than the footer draws it on two rows.
  const footerRows = [1, 2].find(count => lines.slice(footer - count + 1, footer + 1).map(row => row.trim()).join(' ') === profile.footer);
  if (title < 0 || !footerRows || footer - title >= bounds.rows) return failed;
  const choices = nonempty.slice(-2 - footerRows, -footerRows), matched = profile.rows.map((pattern, index) => pattern.exec(lines[choices[index]] ?? ''));
  if (choices.length !== 2 || choices[0] <= title || matched.some(item => !item)) return failed;
  const marks = matched.map(item => item![1].trim());
  if (marks.filter(Boolean).length !== 1) return failed;
  const rows = lines.slice(title, footer + 1);
  const sizes = rows.map(row => new TextEncoder().encode(row).length);
  if (rows.some(row => /\p{Cc}/u.test(row)) || sizes.some(size => size > bounds.line) || sizes.reduce((total,size)=>total+size,0) > bounds.bytes) return failed;
  const body = lines.slice(title + 1, choices[0]).map(line => line.trim()).filter(Boolean);
  if (!profile.complete(body, lines.slice(0, title)) || body.some(row => /^[❯›]\s/.test(row))) return failed;
  const options = profile.choices.map(label => ({label})), hint = [profile.footer];
  return {kind: 'dialog', dialog: Object.freeze({id: 'folder-trust', title: profile.title, body, options: Object.freeze(options), highlighted: marks.findIndex(Boolean), hint,
    signature: JSON.stringify([profile.title, body, options, hint]), rows: Object.freeze(rows)})};
}
