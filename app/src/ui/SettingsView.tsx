/*
 * Seek — Settings.
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * This screen used to be one long column of Seek's own preferences, and Iva's
 * verdict on it was "the settings section feels empty, we don't provide a lot
 * of use there". The gap was not decoration: there was no way to say WHERE
 * DOWNLOADS GO. That setting was inherited from a Nicotine+ config import and
 * could only be changed by editing that config by hand — so someone who had
 * never run Nicotine+ had no way to set it at all, and no way to configure
 * what they shared either.
 *
 * The commands for all of it already existed in the sidecar, tested, reachable
 * from a socket and from no screen. See `data/engineStore.ts`.
 *
 * SIX SECTIONS, not one column. The ordering is by what a new user needs
 * first: sign in, say where files go, then the rules, then the network, then
 * the optional external services, then the things you read once.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { sidecarDiagnostics } from '../data/sidecarClient.ts';
import { copyText } from '../data/clipboard.ts';
import { buildReport } from '../domain/bugReport.ts';
import { SegmentedControl, Toggle } from './controls.tsx';
import { useDismiss } from './useDismiss.ts';
import type { Segment } from './controls.tsx';
import { ImportPanel } from './ImportPanel.tsx';
import { SignIn } from './SignIn.tsx';
import { FolderSetting, SharedFolders } from './FolderSettings.tsx';
import { ConnectionsPanel, ProfilePanel } from './ProfilePanel.tsx';
import type { SidecarClient } from '../data/sidecarClient.ts';
import type { PrefsSession } from '../data/prefsStore.ts';
import type { EngineSession } from '../data/engineStore.ts';
import type { YoutubeSession } from '../data/youtubeStore.ts';
import type { ConnectionsSession, ProfileSession } from '../data/profileStore.ts';
import type { People } from '../data/peopleStore.ts';
import { reportFailure } from '../data/failures.ts';
import { readableError } from '../domain/folders.ts';
import { IconInfo } from '../icons/index.tsx';

type Tab = 'account' | 'folders' | 'downloads' | 'network' | 'lookups' | 'about';

const TABS: Segment<Tab>[] = [
  { value: 'account', label: 'Account' },
  { value: 'folders', label: 'Folders' },
  { value: 'downloads', label: 'Downloads' },
  { value: 'network', label: 'Network' },
  { value: 'lookups', label: 'Lookups' },
  { value: 'about', label: 'About' },
];

/* ------------------------------------------------------------- primitives */

export function Group({
  title, children, footnote,
}: {
  title?: string;
  children: React.ReactNode;
  footnote?: string;
}) {
  return (
    <section className="settings__group">
      {title && <h2 className="settings__title">{title}</h2>}
      <div className="settings__rows">{children}</div>
      {footnote && <p className="settings__footnote">{footnote}</p>}
    </section>
  );
}

export function Row({
  label, hint, control, help,
}: {
  label: string;
  hint?: string;
  control: React.ReactNode;
  help?: React.ReactNode;
}) {
  return (
    <div className="settings__row">
      <div className="settings__text">
        <span className="settings__label">
          {label}
          {help}
        </span>
        {hint && <span className="settings__hint">{hint}</span>}
      </div>
      <div className="settings__control">{control}</div>
    </div>
  );
}

/**
 * "Learn how to" — a popover of numbered steps.
 *
 * The dismissal listeners are on `document` rather than on the panel, which is
 * the same choice `QualityIndicator` made and for the same measured reason:
 * a handler on the element only fires where focus happens to be, and Escape
 * stopped working the moment anything else held it.
 */
function HowTo({ title, steps, note }: { title: string; steps: string[]; note?: string }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const id = useId();

  useDismiss(open, [wrapRef], () => setOpen(false));

  return (
    <span className="howto" ref={wrapRef}>
      <button
        type="button"
        className="howto__trigger"
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        aria-label={`How to get ${title}`}
        onPointerDown={(e) => {
          // Same reason as the copies chip: without this the browser's own
          // mousedown focus lands after the panel mounts and pulls focus back
          // out of it.
          e.preventDefault();
        }}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.stopPropagation();
          }
        }}
      >
        <IconInfo size={13} painted={1.5} />
      </button>
      {open && (
        <span className="howto__panel" id={id} role="note">
          <span className="howto__title">{title}</span>
          <ol className="howto__steps">
            {steps.map((step) => <li key={step}>{step}</li>)}
          </ol>
          {note && <span className="howto__note">{note}</span>}
        </span>
      )}
    </span>
  );
}

/** A password field with a Save/Clear button. Three of these exist. */
function SecretRow({
  label, hint, placeholderSet, placeholderUnset, stored, ariaLabel, available, onSave, help,
}: {
  label: string;
  hint: string;
  placeholderSet: string;
  placeholderUnset: string;
  stored: boolean;
  ariaLabel: string;
  available: boolean;
  onSave(value: string): void;
  help?: React.ReactNode;
}) {
  const [draft, setDraft] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  /* WHY THESE ARE TWO BUTTONS.
   *
   * They used to be one, whose label flipped to "Clear" the moment the field
   * emptied — which is exactly what saving does. So: paste a token, press Save,
   * the field clears, and the button under the user's finger silently becomes a
   * destroy button. A second press — a double-click, or clicking again to check
   * it took — sent an empty string, and the sidecar reads empty as "delete it".
   *
   * Reported from real use: "i pasted and saved the token, now the search says
   * discogs token needed". It fires on pointerDOWN, so a stray double-tap was
   * enough, and nothing said the token had gone.
   *
   * Save is now disabled with nothing to save, Clear only exists when there IS
   * something to clear, and Clear asks twice.
   */
  return (
    <Row
      label={label}
      hint={hint}
      help={help}
      control={(
        <span className="settings__inline">
          <input
            className="settings__input"
            type="password"
            value={draft}
            placeholder={stored ? placeholderSet : placeholderUnset}
            aria-label={ariaLabel}
            onChange={(e) => {
              setDraft(e.target.value);
              // Typing is a change of mind about clearing.
              setConfirmClear(false);
            }}
          />
          <button
            type="button"
            className="btn pressable"
            disabled={!available || !draft.trim()}
            onClick={() => {
              if (!draft.trim()) return;
              onSave(draft);
              setDraft('');
              setConfirmClear(false);
            }}
          >
            Save
          </button>
          {stored && (
            <button
              type="button"
              className="btn pressable"
              disabled={!available}
              aria-label={confirmClear ? `Confirm clearing ${label}` : `Clear ${label}`}
              /* onClick, not onPointerDown: the rest of the app uses pointerDown
                 for responsiveness, but this one throws away a credential the
                 user had to leave the app to obtain. */
              onClick={() => {
                if (!confirmClear) {
                  setConfirmClear(true);
                  return;
                }
                onSave('');
                setConfirmClear(false);
              }}
            >
              {confirmClear ? 'Really clear?' : 'Clear'}
            </button>
          )}
        </span>
      )}
    />
  );
}

/* ------------------------------------------------------------------ screen */

export function SettingsView({
  client, serverState, serverError, prefs, engine, profile, connections, youtube, people, initialTab,
}: {
  /** The tab to open on. Account when absent. */
  initialTab?: Tab;
  client: SidecarClient | null;
  serverState: string | null;
  /** Why we are not signed in, as the sidecar's code. */
  serverError?: string | null;
  prefs: PrefsSession;
  engine: EngineSession;
  profile: ProfileSession;
  connections: ConnectionsSession;
  youtube: YoutubeSession;
  people: People;
}) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'account');
  const signedIn = serverState === 'online' || serverState === 'away';
  const { settings } = prefs;
  const engineSettings = engine.settings;
  const [error, setError] = useState<string | null>(null);

  /* Every engine save funnels through here so one failed write cannot leave a
   * section showing a value the config does not hold. */
  const saveEngine = useCallback((patch: Parameters<EngineSession['save']>[0]) => {
    setError(null);
    void engine.save(patch).catch((e) => setError(readableError(e)));
  }, [engine]);

  /* A switch for one boolean engine setting, or "Not connected" before the
     engine has answered. */
  const engineToggle = (
    field: 'portMapping' | 'preferBuddies' | 'fifoQueue' | 'buddiesUnlimited',
    label: string,
  ) => (engineSettings ? (
    <Toggle checked={engineSettings[field]} onChange={(v) => saveEngine({ [field]: v })} label={label} />
  ) : <span className="settings__static">Not connected</span>);

  return (
    <>
      <header data-tauri-drag-region="deep" className="header header--plain">
        <h1 className="pane__title">Settings</h1>
        <div className="settings__tabs">
          <SegmentedControl<Tab>
            segments={TABS}
            value={tab}
            onChange={setTab}
            label="Settings section"
          />
        </div>
      </header>

      <div className="pane__scroll">
        <div className="settings">
          {!prefs.available && (
            <p className="settings__notice">
              Not connected to the sidecar, so changes here cannot be saved.
            </p>
          )}
          {error && (
            <p className="settings__notice settings__notice--error" role="alert">
              {error}
            </p>
          )}
          {/* A failed save used to be discarded, while the field optimistically
              showed the new value — so a token could read as saved and not be.
              That is what a user hit; it must never be silent again. */}
          {prefs.saveError && (
            <p className="settings__notice settings__notice--error" role="alert">
              Could not save that: {prefs.saveError}
            </p>
          )}
          {/* Queued, not lost. The engine runs commands on one thread, and on a
              first launch the queue in front of a write can be long — telling
              someone their change failed while it is still being applied is the
              error that made the app look broken when it was only slow. */}
          {prefs.saveBusy && !prefs.saveError && (
            <p className="settings__notice" role="status">
              Still saving — the engine is busy. This will finish on its own.
            </p>
          )}

          {tab === 'account' && (
            <>
              <Group
                title="Your Soulseek account"
                footnote="Seek keeps its own configuration. Importing copies from Nicotine+ once; it does not link the two, and Nicotine+ is left untouched."
              >
                <div className="settings__row settings__row--block">
                  <SignIn client={client} state={serverState} problem={serverError} settings={prefs.settings} />
                </div>
                <Row
                  label="Sign in automatically"
                  hint={settings.hasCredentials
                    ? `Signs in as ${settings.username || 'the stored account'} when Seek opens.`
                    : 'Nothing is stored yet — sign in once and Seek will remember it.'}
                  control={(
                    <Toggle
                      checked={settings.autoConnect}
                      onChange={(v) => prefs.patch({ autoConnect: v })}
                      label="Sign in automatically"
                    />
                  )}
                />
                <div className="settings__row settings__row--block">
                  <ImportPanel client={client} onApplied={engine.reload} />
                </div>
              </Group>

              <ProfilePanel profile={profile} />

              <Group
                title="Away"
                footnote="Away tells people you may be slow to answer. The automatic reply goes once to each person per away spell, and only for messages sent while you are away."
              >
                <Row
                  label="Show me as away"
                  hint={signedIn ? 'Remembered until you turn it off.' : 'Available once you are signed in.'}
                  control={(
                    <Toggle
                      checked={serverState === 'away'}
                      disabled={!signedIn}
                      onChange={(v) => {
                        void client?.request('users.away', { on: v, remember: true })
                          .catch((e) => reportFailure(v ? 'Set away' : 'Come back', e));
                      }}
                      label="Show me as away"
                    />
                  )}
                />
                <Row
                  label="Go away automatically after"
                  hint="Minutes without touching Seek. 0 never does. Coming back clears it, unless you set away yourself."
                  control={(
                    <NumberSetting
                      value={engineSettings?.autoAwayMinutes ?? 0}
                      min={0}
                      max={1440}
                      step={5}
                      suffix="minutes"
                      ariaLabel="Minutes before going away automatically, 0 for never"
                      available={engine.available}
                      onCommit={(v) => saveEngine({ autoAwayMinutes: v })}
                    />
                  )}
                />
                <TextSetting
                  label="Automatic reply"
                  hint="Sent when someone messages you while you are away. Leave it empty to send nothing."
                  value={engineSettings?.autoReply ?? ''}
                  available={engine.available}
                  onCommit={(v) => saveEngine({ autoReply: v })}
                />
              </Group>

              <Group
                title="Privacy"
                footnote="Seek collects nothing, sends no telemetry, and has no crash reporting. Peer reliability is computed from your own transfer history and never leaves this machine."
              >
                <Row
                  label="Telemetry"
                  hint="There is none, and there is no switch because there is nothing to switch off."
                  control={<span className="settings__static">None</span>}
                />
              </Group>
            </>
          )}

          {tab === 'folders' && (
            <>
              <Group
                title="Where files go"
                footnote="Every folder here is checked before it is saved: Seek writes a file into the folder and deletes it, because on a Mac neither a read-only volume nor a folder macOS has not granted access to shows up in the permissions."
              >
                <FolderSetting
                  label="Downloads"
                  purpose="download"
                  value={engineSettings?.downloadFolder ?? ''}
                  engine={engine}
                  onSave={(path) => saveEngine({ downloadFolder: path })}
                />
                <FolderSetting
                  label="Files in progress"
                  purpose="incomplete"
                  value={engineSettings?.incompleteFolder ?? ''}
                  engine={engine}
                  onSave={(path) => saveEngine({ incompleteFolder: path })}
                  hint="Partial downloads live here until they finish, then move to the downloads folder. Keeping it on the same volume makes that a rename rather than a copy."
                />
                <FolderSetting
                  label="Rekordbox"
                  purpose="download"
                  value={engineSettings?.rekordboxFolder ?? ''}
                  engine={engine}
                  onSave={(path) => saveEngine({ rekordboxFolder: path })}
                  hint="Send to Rekordbox copies a finished release here, in its own folder. Rekordbox does not watch folders, so import this one in Rekordbox yourself. Your downloads stay where they are."
                />
              </Group>

              <SharedFolders engine={engine} />
            </>
          )}

          {tab === 'downloads' && (
            <>
              <Group
                title="Choosing what to take"
                footnote="These apply when you queue something. A refused download always says why rather than quietly not happening."
              >
                <Row
                  label="Prefer lossless"
                  hint="When a track has several sources, take the best lossless one instead of the highest overall score — a free fast 320 usually out-scores a queued FLAC."
                  control={(
                    <Toggle
                      checked={settings.preferLossless}
                      onChange={(v) => prefs.patch({ preferLossless: v })}
                      label="Prefer lossless"
                    />
                  )}
                />
                <Row
                  label="Minimum bitrate"
                  hint="Refuse lossy files below this. Never applied to lossless, which advertises no bitrate at all. 0 disables it."
                  control={(
                    <NumberSetting
                      value={settings.minBitrate}
                      min={0}
                      max={1411}
                      step={32}
                      suffix="kbps"
                      ariaLabel="Minimum bitrate in kbps"
                      available
                      onCommit={(v) => prefs.patch({ minBitrate: v })}
                    />
                  )}
                />
                <Row
                  label="Reject suspected transcodes"
                  hint="Refuse files the physics check flags. The check is a prediction from metadata, so this errs on the side of not downloading."
                  control={(
                    <Toggle
                      checked={settings.rejectTranscodes}
                      onChange={(v) => prefs.patch({ rejectTranscodes: v })}
                      label="Reject suspected transcodes"
                    />
                  )}
                />
              </Group>

              <Group
                title="Auto-download"
                footnote="For everything on the Want List with auto-download on, on top of the rules above. To narrow one entry further, use its ⋯ menu. A file you turn down is not fetched again, whoever offers it."
              >
                <Row
                  label="Lossless only"
                  hint="Never take an MP3 or other lossy file on its own. Rarer tracks may take much longer to turn up."
                  control={(
                    <Toggle
                      checked={settings.autoLosslessOnly}
                      onChange={(v) => prefs.patch({ autoLosslessOnly: v })}
                      label="Auto-download lossless only"
                    />
                  )}
                />
                <Row
                  label="Minimum bitrate"
                  hint="Skip lossy files below this, and any that do not state a bitrate. Lossless always passes. 0 disables it."
                  control={(
                    <NumberSetting
                      value={settings.autoMinBitrate}
                      min={0}
                      max={320}
                      step={32}
                      suffix="kbps"
                      ariaLabel="Minimum bitrate for auto-download in kbps"
                      available
                      onCommit={(v) => prefs.patch({ autoMinBitrate: v })}
                    />
                  )}
                />
                <Row
                  label="Spectrum must reach"
                  hint="After downloading, pass over a file that cuts off below this and look for another. A 128 kbps MP3 stops near 16 kHz, whatever it claims; a real 320 reaches about 20. The file stays in Completed. 0 leaves every file to you."
                  control={(
                    <NumberSetting
                      value={settings.autoMinCutoffKhz}
                      min={0}
                      max={22}
                      step={1}
                      suffix="kHz"
                      ariaLabel="Lowest acceptable spectrum cutoff for auto-download in kHz"
                      available
                      onCommit={(v) => prefs.patch({ autoMinCutoffKhz: v })}
                    />
                  )}
                />
              </Group>

              <Group
                title="Keeping the list readable"
                footnote="Neither of these touches a file, and neither cancels anything. The first only changes which list a download appears in; the second forgets records Seek is holding."
              >
                <Row
                  label="Move silent downloads to Failed"
                  hint="A download that has not moved a byte for this long is shown under Failed instead of Downloads. Seek does not cancel it — it keeps its place in the peer's queue, which is often hours long, and it returns here by itself if it starts again. 0 never moves anything."
                  control={(
                    <NumberSetting
                      value={settings.stalledFailMinutes}
                      min={0}
                      max={1440}
                      step={5}
                      suffix="minutes"
                      ariaLabel="Minutes of silence before showing a download under Failed"
                      available
                      onCommit={(v) => prefs.patch({ stalledFailMinutes: v })}
                    />
                  )}
                />
                <Row
                  label="Forget completed downloads"
                  hint="Clear finished downloads from the Completed list once they are this old. This forgets Seek's RECORD of the download — the files on disk are never touched. 0 keeps them forever."
                  control={(
                    /* Committed on Return or leaving the field, never per
                       keystroke: typing "30" used to pass through 3, and the
                       once-a-minute sweep could forget everything older than
                       three days before the 0 arrived. */
                    <NumberSetting
                      value={settings.clearCompletedDays}
                      min={0}
                      max={365}
                      step={1}
                      suffix="days"
                      ariaLabel="Days before forgetting a completed download"
                      available
                      onCommit={(v) => prefs.patch({ clearCompletedDays: v })}
                    />
                  )}
                />
              </Group>

              <Group title="After downloading">
                {/* Stated where the switches are, not on a screen you visit
                    afterwards. Everything in this group changes files on disk,
                    and Rekordbox remembers a track by its PATH — so the danger
                    is specific rather than vague, and worth naming precisely:
                    `autoOrganise` MOVES and therefore breaks the reference,
                    `embedArtwork` rewrites in place and does not, and
                    `writeCoverJpg` only adds a sibling file.

                    This is a warning, not a solution, and it should not stay
                    one. The fix that would remove it without ever writing to
                    the Rekordbox database — a non-negotiable, and rightly, since
                    that file is held open, encrypted since 6, and a half-written
                    row costs someone their library — is to read the collection
                    XML Rekordbox EXPORTS, and refuse to move the files already
                    in it. That turns this paragraph into a guarantee. */}
                <p className="settings__notice settings__notice--warn">
                  <strong>If these files are already in Rekordbox:</strong> moving
                  a track makes Rekordbox show it as missing, because it remembers
                  where the file was, not what it is. Rewriting tags in place does
                  not lose the track, but Rekordbox keeps its own copy of the
                  metadata and will not pick the change up. Seek never touches the
                  Rekordbox database itself. Organise files before you import them,
                  or leave these off for a collection Rekordbox already knows.
                </p>
                <Row
                  label="Organise completed downloads"
                  hint="Moves each finished release — with its cover, cue and checksum files — into Artist/Year - Album/ using the MusicBrainz match. Only with a confident match; never overwrites; never leaves the download folder."
                  control={(
                    <Toggle
                      checked={settings.autoOrganise}
                      onChange={(v) => prefs.patch({ autoOrganise: v })}
                      label="Organise completed downloads"
                    />
                  )}
                />
                <Row
                  label="Embed artwork into file tags"
                  hint="Writes the release's cover into each downloaded file that has none. Skipped for a release that came with an .md5, because changing the file would break the uploader's checksum."
                  control={(
                    <Toggle
                      checked={settings.embedArtwork}
                      onChange={(v) => prefs.patch({ embedArtwork: v })}
                      label="Embed artwork"
                    />
                  )}
                />
                <Row
                  label="Write cover.jpg into the release folder"
                  hint="Saves the release's cover beside the files, unless the folder already has one."
                  control={(
                    <Toggle
                      checked={settings.writeCoverFile}
                      onChange={(v) => prefs.patch({ writeCoverFile: v })}
                      label="Write cover.jpg"
                    />
                  )}
                />
              </Group>

              <Group title="Digging">
                <Row
                  label="Group saved links into digging sessions"
                  hint="When several links are saved to the want list within a few minutes, gather them under one session. Only ever adds a grouping — nothing is hidden or changed."
                  control={(
                    <Toggle
                      checked={settings.autoDigSessions}
                      onChange={(v) => prefs.patch({ autoDigSessions: v })}
                      label="Group saved links into digging sessions"
                    />
                  )}
                />
              </Group>
            </>
          )}

          {tab === 'network' && (
            <>
              <Group
                title="Connection"
                footnote="Soulseek needs one incoming port reachable from outside. Without it you can still search and download from people whose port IS open, but nobody can reach you, which costs you upload credit and therefore queue position."
              >
                <Row
                  label="Listening port"
                  hint="Forward this port on your router to be reachable. Changing it takes effect on the next sign-in."
                  control={(
                    <NumberSetting
                      value={engineSettings?.listenPort ?? 0}
                      /* Below 1024 needs root on macOS, and Soulseek clients
                       * conventionally sit well above it. */
                      min={1024}
                      max={65535}
                      step={1}
                      ariaLabel="Listening port"
                      available={engine.available}
                      onCommit={(port) => saveEngine({ listenPort: port })}
                    />
                  )}
                />
                <Row
                  label="Forward the port automatically"
                  hint="Asks your router to open the listening port (NAT-PMP or UPnP), as Nicotine+ does by default. Turn it off if you forward the port by hand or your network forbids it."
                  control={engineToggle('portMapping', 'Forward the port automatically')}
                />
                <Row
                  label="Your address"
                  hint="How the Soulseek server sees you. Only known while signed in."
                  control={(
                    <span className="settings__static tnum">
                      {engine.publicAddress ?? 'Not signed in'}
                    </span>
                  )}
                />
              </Group>

              <Group
                title="Speed limits"
                footnote="0 means unlimited. Limiting uploads is usually the wrong instinct — upload speed is what earns queue position on Soulseek."
              >
                {/* Bytes/sec on the wire, KB/s in the field — nobody thinks in bytes/sec. */}
                <Row
                  label="Maximum download speed"
                  hint="Across all downloads together, not per transfer."
                  control={(
                    <NumberSetting
                      value={Math.round((engineSettings?.maxDownloadSpeed ?? 0) / 1024)}
                      min={0}
                      max={Number.MAX_SAFE_INTEGER}
                      step={64}
                      suffix="KB/s"
                      ariaLabel="Maximum download speed in kilobytes per second, 0 for unlimited"
                      available={engine.available}
                      onCommit={(kb) => saveEngine({ maxDownloadSpeed: kb * 1024 })}
                    />
                  )}
                />
                <Row
                  label="Maximum upload speed"
                  hint="Across all uploads together."
                  control={(
                    <NumberSetting
                      value={Math.round((engineSettings?.maxUploadSpeed ?? 0) / 1024)}
                      min={0}
                      max={Number.MAX_SAFE_INTEGER}
                      step={64}
                      suffix="KB/s"
                      ariaLabel="Maximum upload speed in kilobytes per second, 0 for unlimited"
                      available={engine.available}
                      onCommit={(kb) => saveEngine({ maxUploadSpeed: kb * 1024 })}
                    />
                  )}
                />
                <Row
                  label="Upload slots"
                  hint="How many people can download from you at once. Everyone else waits in your queue."
                  control={(
                    /* At least 1: the engine treats 0 as 1 (uploads.py:237),
                       so a 0 here described a state that did not exist. */
                    <NumberSetting
                      value={engineSettings?.uploadSlots ?? 1}
                      min={1}
                      max={99}
                      step={1}
                      ariaLabel="Upload slots"
                      available={engine.available}
                      onCommit={(v) => saveEngine({ uploadSlots: v })}
                    />
                  )}
                />
              </Group>

              <Group
                title="Upload queue"
                footnote="Limits apply to new requests; files someone has already queued stay queued. Soulseek's server-privileged users always go first, whatever is set here."
              >
                <Row
                  label="Serve buddies first"
                  hint="People you follow go to the front of your queue."
                  control={engineToggle('preferBuddies', 'Serve buddies first')}
                />
                <Row
                  label="First come, first served"
                  hint="Off, the default: everyone waiting gets one file in turn, so one big request cannot hold up everybody else."
                  control={engineToggle('fifoQueue', 'First come, first served')}
                />
                <Row
                  label="Files one person may queue"
                  hint="0 means no limit."
                  control={(
                    <NumberSetting
                      value={engineSettings?.queueLimitFiles ?? 0}
                      min={0}
                      max={100000}
                      step={10}
                      suffix="files"
                      ariaLabel="Files one person may queue, 0 for no limit"
                      available={engine.available}
                      onCommit={(v) => saveEngine({ queueLimitFiles: v })}
                    />
                  )}
                />
                <Row
                  label="Megabytes one person may queue"
                  hint="0 means no limit."
                  control={(
                    <NumberSetting
                      value={engineSettings?.queueLimitMb ?? 0}
                      min={0}
                      max={10000000}
                      step={100}
                      suffix="MB"
                      ariaLabel="Megabytes one person may queue, 0 for no limit"
                      available={engine.available}
                      onCommit={(v) => saveEngine({ queueLimitMb: v })}
                    />
                  )}
                />
                <Row
                  label="No limits for buddies"
                  hint="The two limits above do not apply to people you follow."
                  control={engineToggle('buddiesUnlimited', 'No limits for buddies')}
                />
              </Group>

              <PeopleLists people={people} available={signedIn} />

              <ConnectionsPanel connections={connections} />

              <Group
                title="Transfers"
                footnote="Soulseek has no stall signal of its own — a transfer that has quietly died looks exactly like one that is queued. Seek decides from the progress it can see."
              >
                <Row
                  label="Call a download stalled after"
                  hint="Zero progress for this long while supposedly transferring."
                  control={(
                    <NumberSetting
                      value={engineSettings?.stallSeconds ?? 0}
                      min={10}
                      max={3600}
                      step={10}
                      suffix="seconds"
                      ariaLabel="Stall timeout in seconds"
                      available={engine.available}
                      onCommit={(v) => saveEngine({ stallSeconds: v })}
                    />
                  )}
                />
              </Group>

              <Group
                title="Greeting people who download from you"
                footnote="Each person is messaged once, ever — a fifteen-track album is one message, and someone who comes back next month gets nothing. Runs only while Seek is open, and sends at most twenty greetings per run."
              >
                <Row
                  label="Say hello on a first download"
                  hint="Sends a private message the first time someone finishes taking a file from you. It goes out with Soulseek's “[Automatic Message]” prefix, so nobody is misled about it being automated."
                  control={(
                    <Toggle
                      checked={settings.uploadGreetingEnabled}
                      onChange={(v) => prefs.patch({ uploadGreetingEnabled: v })}
                      label="Say hello on a first download"
                    />
                  )}
                />
                {/* Committed on blur or Return, never per keystroke: each commit
                    writes the state file and rebroadcasts every setting. Clearing
                    the box brings the default back — the sidecar answers '' with
                    the default text, and the field follows it. */}
                <TextSetting
                  label="Message"
                  hint="One line — Soulseek removes line breaks before delivering it. Clear the box to go back to the default."
                  value={settings.uploadGreeting}
                  available
                  onCommit={(v) => prefs.patch({ uploadGreeting: v })}
                />
              </Group>
            </>
          )}

          {tab === 'lookups' && (
            <>
              <Group
                title="External lookups"
                footnote="Soulseek transmits no artwork. Turning this off keeps Seek from contacting these services. The check for new Seek versions is separate, under About."
              >
                <Row
                  label="Look up artwork and release data"
                  hint="MusicBrainz, Cover Art Archive, and Deezer. Rate-limited and cached."
                  control={(
                    <Toggle
                      checked={settings.externalLookups}
                      onChange={(v) => prefs.patch({ externalLookups: v })}
                      label="Enable external lookups"
                    />
                  )}
                />
                <SecretRow
                  label="Discogs token"
                  hint="Optional, but Discogs is the one that actually knows underground electronic releases."
                  placeholderSet="Token saved"
                  placeholderUnset="Personal access token"
                  stored={settings.discogsToken}
                  ariaLabel="Discogs personal access token"
                  available={prefs.available}
                  onSave={(v) => prefs.patch({ discogsToken: v })}
                  help={(
                    <HowTo
                      title="a Discogs token"
                      steps={[
                        'Sign in at discogs.com, then open Settings → Developers.',
                        'Press "Generate new token" under Personal access token.',
                        'Copy the token it shows and paste it here.',
                      ]}
                      note="A personal token is tied to your own account and needs no app registration. Discogs allows 60 requests a minute with one; Seek stays well under that."
                    />
                  )}
                />
                <SecretRow
                  label="AcoustID application key"
                  hint="Needed to identify a track by its sound. Free from acoustid.org. Drop an audio file on the search field once it is set."
                  placeholderSet="Key saved"
                  placeholderUnset="Application key"
                  stored={settings.acoustidApiKey}
                  ariaLabel="AcoustID application key"
                  available={prefs.available}
                  onSave={(v) => prefs.patch({ acoustidApiKey: v })}
                  help={(
                    <HowTo
                      title="an AcoustID key"
                      steps={[
                        'Register an account at acoustid.org.',
                        'Go to acoustid.org/new-application and register an application — any name will do.',
                        'Copy the API key shown for that application and paste it here.',
                      ]}
                      note="This is the APPLICATION key, not the API key on your profile page. The profile one is for submitting fingerprints and AcoustID rejects it for lookups — which cost an hour to work out here, because the rejection arrives as an empty result rather than an error."
                    />
                  )}
                />
                <Row
                  label="Artwork cache limit"
                  hint="Least-recently-used eviction once the cap is reached."
                  control={(
                    <NumberSetting
                      value={settings.artworkCacheMb}
                      min={50}
                      max={100_000}
                      step={50}
                      suffix="MB"
                      ariaLabel="Artwork cache limit in megabytes"
                      available
                      onCommit={(v) => prefs.patch({ artworkCacheMb: v })}
                    />
                  )}
                />
              </Group>

              <Group title="YouTube">
                <SecretRow
                  label="YouTube Data API key"
                  hint="Needed to read a public playlist's contents."
                  placeholderSet="Key saved"
                  placeholderUnset="API key"
                  stored={settings.youtubeApiKey}
                  ariaLabel="YouTube Data API key"
                  available={prefs.available}
                  onSave={(v) => prefs.patch({ youtubeApiKey: v })}
                  help={(
                    <HowTo
                      title="a YouTube Data API key"
                      steps={[
                        'Open console.cloud.google.com and create a project, or pick an existing one.',
                        'In APIs & Services → Library, search for "YouTube Data API v3" and enable it.',
                        'In APIs & Services → Credentials, press Create credentials → API key.',
                        'Copy the key and paste it here.',
                      ]}
                      note="An API key reads only PUBLIC playlists. To pull in your own private playlists and liked videos, add a Google OAuth client below and sign in — that is optional and separate from this key."
                    />
                  )}
                />
                <SecretRow
                  label="Google OAuth client id"
                  hint="Optional. With the secret below, unlocks private playlists and liked videos."
                  placeholderSet="Client id saved"
                  placeholderUnset="Client id"
                  stored={settings.youtubeOauthClientId}
                  ariaLabel="Google OAuth client id"
                  available={prefs.available}
                  onSave={(v) => prefs.patch({ youtubeOauthClientId: v })}
                  help={(
                    <HowTo
                      title="a Google OAuth client"
                      steps={[
                        'In the same Google Cloud project, open APIs & Services → Credentials.',
                        'Press Create credentials → OAuth client ID, and choose "Desktop app".',
                        'Copy the client ID here, and the client secret into the field below.',
                        'On the OAuth consent screen, add yourself as a Test user so Google lets you through.',
                      ]}
                      note="A Desktop client. Google issues a client secret for it and its own docs treat that as non-confidential for an installed app — Seek still keeps it on the sidecar and never echoes it. Sign-in uses a loopback redirect with PKCE; no secret rides on the URL."
                    />
                  )}
                />
                <SecretRow
                  label="Google OAuth client secret"
                  hint="The secret paired with the client id above."
                  placeholderSet="Secret saved"
                  placeholderUnset="Client secret"
                  stored={settings.youtubeOauthClientSecret}
                  ariaLabel="Google OAuth client secret"
                  available={prefs.available}
                  onSave={(v) => prefs.patch({ youtubeOauthClientSecret: v })}
                />
                <Row
                  label="Google sign-in"
                  hint="Opens your browser to consent. Only what you allow — read-only YouTube."
                  control={(
                    <span className="settings__inline">
                      {youtube.auth.signedIn ? (
                        <>
                          <span className="settings__ok">
                            Signed in{youtube.auth.account ? ` as ${youtube.auth.account}` : ''}
                          </span>
                          <button
                            type="button"
                            className="btn pressable"
                            disabled={!prefs.available}
                            onClick={() => youtube.signOut()}
                          >
                            Sign out
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn pressable"
                          /* Enabled from the STORED-credential booleans, which
                             update the moment the id and secret are saved —
                             `youtube.auth.configured` is only refreshed at mount
                             and on an auth event, so it lagged a just-pasted
                             credential and left this button dead. */
                          disabled={!prefs.available
                            || !(settings.youtubeOauthClientId && settings.youtubeOauthClientSecret)}
                          title={settings.youtubeOauthClientId && settings.youtubeOauthClientSecret
                            ? 'Open the browser and sign in to Google'
                            : 'Add a client id and secret first'}
                          onClick={() => youtube.signIn()}
                        >
                          Sign in with Google
                        </button>
                      )}
                    </span>
                  )}
                />
                {youtube.auth.error && (
                  <p className="signin__error" role="alert">
                    Google sign-in: {youtube.auth.error}
                  </p>
                )}
              </Group>
            </>
          )}

          {tab === 'about' && <About client={client} prefs={prefs} />}
        </div>
      </div>
    </>
  );
}

/* A committed-on-blur number, so a half-typed port is never sent. */
export function NumberSetting({
  value, min, max, step, suffix, ariaLabel, available, onCommit,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  ariaLabel: string;
  available: boolean;
  onCommit(v: number): void;
}) {
  const [draft, setDraft] = useState(() => String(value));
  const last = useRef(value);
  /* Only an edit is committed. Before the engine has answered, `value` is a
     placeholder 0; clamping that to the port's 1024 floor and "saving" it
     would overwrite the real port with a number nobody typed. A flag rather
     than comparing draft with value: the two disagree for a frame whenever
     the engine's answer lands. */
  const edited = useRef(false);

  // Follow the engine when it changes underneath us — after a save, or after
  // an import — but never while the field is being typed in.
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      edited.current = false;
      setDraft(String(value));
    }
  }, [value]);

  const commit = () => {
    if (!edited.current) return;
    edited.current = false;
    const n = Math.min(max, Math.max(min, Math.floor(Number(draft) || 0)));
    setDraft(String(n));
    if (n !== value) onCommit(n);
  };

  /* Leaving Settings with the field still focused (⌘1, say) removes it without
     a blur on most engines, which would drop what was typed. Commit on the way
     out instead. Refs, because the cleanup must see the latest values. */
  const pending = useRef({ draft, value, min, max, onCommit });
  pending.current = { draft, value, min, max, onCommit };
  useEffect(() => () => {
    const p = pending.current;
    if (!edited.current || p.draft.trim() === '') return;
    const n = Math.min(p.max, Math.max(p.min, Math.floor(Number(p.draft) || 0)));
    if (n !== p.value) p.onCommit(n);
  }, []);

  return (
    <span className="settings__inline">
      <input
        className="settings__input settings__input--num tnum"
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={!available}
        aria-label={ariaLabel}
        onChange={(e) => { edited.current = true; setDraft(e.target.value); }}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
      />
      {suffix && <span className="settings__unit">{suffix}</span>}
    </span>
  );
}

/** One line of text, committed on blur or Return like `NumberSetting`. */
function TextSetting({
  label, hint, value, available, onCommit,
}: {
  label: string;
  hint: string;
  value: string;
  available: boolean;
  onCommit(v: string): void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setDraft(value);
    }
  }, [value]);
  const commit = () => { if (draft.trim() !== value) onCommit(draft.trim()); };
  return (
    <div className="settings__row settings__row--block">
      <div className="folderset__head">
        <label className="settings__label" htmlFor={id}>{label}</label>
        <span className="settings__hint">{hint}</span>
      </div>
      <input
        id={id}
        className="settings__input settings__input--wide"
        type="text"
        value={draft}
        disabled={!available}
        spellCheck
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') setDraft(value);
        }}
      />
    </div>
  );
}

/*
 * Who you ignore and who you ban. Usually set from a person's menu; listed
 * here so they can be undone, and so someone you cannot see right now (a
 * leecher who has gone offline) can still be banned by name.
 */
function PeopleLists({ people, available }: { people: People; available: boolean }) {
  const [name, setName] = useState('');
  const who = name.trim();
  const list = (title: string, names: ReadonlySet<string>, undo: (u: string) => void, verb: string) => (
    <div className="settings__row settings__row--block">
      <div className="folderset__head">
        <span className="settings__label">{title}</span>
        <span className="settings__hint tnum">{names.size === 0 ? 'Nobody.' : `${names.size}`}</span>
      </div>
      {names.size > 0 && (
        <ul className="peoplelist">
          {[...names].sort((a, b) => a.localeCompare(b)).map((u) => (
            <li key={u} className="peoplelist__item">
              <span className="peoplelist__name">{u}</span>
              <button type="button" className="verify pressable" onClick={() => undo(u)}>{verb}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <Group
      title="Ignored and banned"
      footnote="Ignore hides someone's messages in rooms and private chat; they can still search and download from you. Ban stops them searching your shares and downloading from you, and cancels what they had queued."
    >
      {list('Ignored', people.ignored, (u) => people.ignore(u, false), 'Stop ignoring')}
      {list('Banned', people.banned, (u) => people.ban(u, false), 'Lift ban')}
      <div className="settings__row">
        <input
          className="settings__input"
          value={name}
          placeholder="Username"
          aria-label="Username to ignore or ban"
          spellCheck={false}
          autoCapitalize="none"
          disabled={!available}
          onChange={(e) => setName(e.target.value)}
        />
        <span className="settings__inline">
          <button type="button" className="btn pressable" disabled={!who || !available}
            onClick={() => { people.ignore(who, true); setName(''); }}>Ignore</button>
          <button type="button" className="btn pressable" disabled={!who || !available}
            onClick={() => { people.ban(who, true); setName(''); }}>Ban</button>
        </span>
      </div>
    </Group>
  );
}

function About({ client, prefs }: { client: SidecarClient | null; prefs: PrefsSession }) {
  /* Read at render rather than held in state: the handshake writes it once per
   * connection and nothing changes it in between. */
  const diag = sidecarDiagnostics();
  const [copied, setCopied] = useState(false);
  /* The report itself, shown only when the clipboard refused it. Someone who
   * can see the text can still select it; someone told "Copied" over an empty
   * clipboard cannot do anything at all. */
  const [uncopied, setUncopied] = useState<string | null>(null);

  /* The whole point of the button: the facts live in three places — the app
   * knows its version, the engine knows the OS and the log, and the log is a
   * file inside the .app's data folder. Gathering them by hand is five steps,
   * and most people replying to a Reddit thread will not take them. */
  const copyReport = useCallback(() => {
    if (!client) return;
    void (async () => {
      /* The engine half is best-effort, and that is the point. A sidecar too
       * busy to answer within the request timeout is PRECISELY what the first
       * real user was trying to report, so a report that requires it to reply
       * cannot describe the commonest failure. `buildReport` already words the
       * gap as "engine: not connected" rather than printing a half-empty line. */
      let engine = {
        os: '', arch: '', python: '',
        logPath: '', logTail: '', logBytes: 0, fpcalc: '',
      };
      try {
        engine = await client.request<typeof engine>('app.diagnostics');
      } catch {
        // Keep going with what the app itself knows.
      }
      const report = buildReport({
        appVersion: __APP_VERSION__,
        sidecarVersion: diag.sidecarVersion,
        coreVersion: diag.coreVersion,
        os: engine.os,
        arch: engine.arch,
        logPath: engine.logPath,
        logTail: engine.logTail,
        logBytes: engine.logBytes,
        fpcalc: engine.fpcalc,
      });

      if (await copyText(report)) {
        setUncopied(null);
        setCopied(true);
        // Long enough to read, short enough that the button is ready again
        // if the first paste went somewhere wrong.
        window.setTimeout(() => setCopied(false), 2500);
        return;
      }
      /* Nothing reached the clipboard. Say so and hand over the text. The old
       * code reported success here, which is how this button shipped doing
       * nothing while looking like it worked. */
      setCopied(false);
      setUncopied(report);
    })();
  }, [client, diag]);

  return (
    <>
      <Group title="Seek">
        <Row
          label="Version"
          hint="An unofficial frontend for Nicotine+. Not affiliated with the Nicotine+ team."
          control={<span className="settings__static tnum">{__APP_VERSION__}</span>}
        />
        <Row
          label="Check for updates"
          hint="Looks for a new version on GitHub a few seconds after launch, and asks before installing anything. Off means Seek never contacts GitHub."
          control={(
            <Toggle
              checked={prefs.settings.checkUpdates}
              onChange={(v) => prefs.patch({ checkUpdates: v })}
              label="Check for updates"
            />
          )}
        />
        <Row
          label="Licence"
          hint="Seek is free software, and carries the same licence as the Nicotine+ core it runs."
          control={<span className="settings__static">GPL-3.0-or-later</span>}
        />
      </Group>
      {/* The three facts every bug report needs, in one place, so nobody has to
          be talked through finding them. The log path especially: it is inside
          the app's data folder, which no one will guess at. */}
      <Group
        title="Diagnostics"
        footnote="If something goes wrong, this is what to include. The log records what Seek itself did — not what you searched for, and not who you exchanged files with."
      >
        <Row
          label="Engine"
          hint="The Python sidecar, and the Nicotine+ core it runs."
          control={(
            <span className="settings__static tnum">
              {diag.sidecarVersion || '—'}
              {diag.coreVersion ? ` · core ${diag.coreVersion}` : ''}
            </span>
          )}
        />
        {/* A block row, not a Row with a `control`: the control column is
            sized for a toggle or a short value, and a filesystem path squeezed
            into it wraps the LABEL to one character per line. Measured. */}
        <div className="settings__row settings__row--block">
          <span className="settings__label">Log file</span>
          <p className="settings__hint">
            On this machine only. <b>Copy diagnostics</b> puts the version, your
            macOS details and the end of this log on the clipboard, ready to
            paste into a bug report. Nothing is sent anywhere by Seek.
          </p>
          <p className="settings__path">{diag.logPath || 'Not connected'}</p>
          <button
            type="button"
            className="btn btn--primary pressable settings__copy"
            disabled={!client}
            onClick={copyReport}
          >
            {copied ? 'Copied' : 'Copy diagnostics'}
          </button>
          {/* Only ever rendered because a write was ATTEMPTED and refused, so
              it doubles as the report that the clipboard is unavailable. */}
          {uncopied !== null && (
            <>
              <p className="settings__copyfail">
                Seek could not write to the clipboard on this Mac. The report is
                below — select it and copy it yourself.
              </p>
              <textarea
                className="settings__report"
                readOnly
                rows={12}
                value={uncopied}
                aria-label="Diagnostic report"
                onFocus={(event) => event.currentTarget.select()}
              />
            </>
          )}
        </div>
      </Group>
      <Group
        title="What Seek does not do"
        footnote="These are commitments, not settings, which is why there is nothing here to switch."
      >
        <Row
          label="No telemetry"
          hint="Nothing is collected, nothing is sent, and there is no crash reporting. Seek keeps a diagnostic log on this machine; it goes nowhere unless you attach it to a bug report yourself."
          control={<span className="settings__static">—</span>}
        />
        <Row
          label="Never writes to Rekordbox"
          hint="Send to Rekordbox copies files into a folder you import yourself. Seek never opens, reads or writes the Rekordbox database."
          control={<span className="settings__static">—</span>}
        />
        <Row
          label="Never modifies Nicotine+"
          hint="Seek keeps its own configuration. An import copies from Nicotine+ once and leaves it untouched."
          control={<span className="settings__static">—</span>}
        />
      </Group>
    </>
  );
}
