import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Action,
  ActionPanel,
  Clipboard,
  Icon,
  List,
  Toast,
  closeMainWindow,
  getPreferenceValues,
  showToast,
  Keyboard,
} from "@raycast/api";
import * as path from "node:path";
import { quickEdit } from "./lib/rex";
import {
  keywordsFor,
  readPreview,
  scanVault,
  type NotePreview,
  type VaultNote,
} from "./lib/vault";

interface VaultPreferences {
  vaultPath: string;
  nvimCommand: string;
  openIn: "quickTerminal" | "session";
  sessionLabel: string;
  extraPath?: string;
  rexPath?: string;
  vaultName?: string;
}

export default function Command() {
  const preferences = getPreferenceValues<VaultPreferences>();
  const vaultPath = preferences.vaultPath;
  const vaultName = preferences.vaultName?.trim() || path.basename(vaultPath);

  const [notes, setNotes] = useState<VaultNote[]>([]);
  const [isScanning, setIsScanning] = useState(true);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [previews, setPreviews] = useState<Record<string, NotePreview>>({});
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const pending = useRef<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    scanVault(vaultPath)
      .then((found) => {
        if (cancelled) return;
        setNotes(found);
        setSelectedId(found[0]?.relativePath);
      })
      .catch((error: Error) => {
        showToast(Toast.Style.Failure, "Cannot read the vault", error.message);
      })
      .finally(() => {
        if (!cancelled) setIsScanning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [vaultPath]);

  const selectedNote = useMemo(
    () => notes.find((note) => note.relativePath === selectedId),
    [notes, selectedId],
  );

  // Read the body only for the highlighted note, and drop late answers from
  // notes the cursor has already left.
  useEffect(() => {
    if (selectedNote === undefined) return;
    if (previews[selectedNote.relativePath] !== undefined) return;
    pending.current = selectedNote.relativePath;
    setIsPreviewLoading(true);
    readPreview(selectedNote)
      .then((preview) => {
        if (pending.current !== selectedNote.relativePath) return;
        setPreviews((current) => ({
          ...current,
          [selectedNote.relativePath]: preview,
        }));
      })
      .catch((error: Error) => {
        if (pending.current !== selectedNote.relativePath) return;
        showToast(Toast.Style.Failure, "Cannot read the note", error.message);
      })
      .finally(() => {
        if (pending.current === selectedNote.relativePath)
          setIsPreviewLoading(false);
      });
  }, [selectedNote, previews]);

  const openInRex = useCallback(
    async (note: VaultNote) => {
      // Wait for Rex before closing, so a failure can still show its toast.
      const toast = await showToast(Toast.Style.Animated, "Opening in Rex…");
      try {
        await quickEdit({
          file: note.fullPath,
          vault: vaultPath,
          nvim: preferences.nvimCommand,
          target: preferences.openIn,
          session: preferences.sessionLabel,
          extraPath: preferences.extraPath,
          rexPath: preferences.rexPath,
        });
        await toast.hide();
        await closeMainWindow();
      } catch (error) {
        toast.style = Toast.Style.Failure;
        toast.title = "Failed to open note in Rex";
        toast.message = (error as Error).message;
      }
    },
    [
      vaultPath,
      preferences.nvimCommand,
      preferences.openIn,
      preferences.sessionLabel,
      preferences.extraPath,
      preferences.rexPath,
    ],
  );

  return (
    <List
      isLoading={isScanning}
      isShowingDetail
      searchBarPlaceholder="Search vault notes..."
      onSelectionChange={(id) => setSelectedId(id ?? undefined)}
    >
      {notes.map((note) => {
        const preview = previews[note.relativePath];
        const isSelected = note.relativePath === selectedId;
        return (
          <List.Item
            key={note.relativePath}
            id={note.relativePath}
            title={note.title}
            subtitle={note.folder}
            keywords={keywordsFor(note)}
            detail={
              <List.Item.Detail
                isLoading={isSelected && isPreviewLoading}
                markdown={preview?.markdown ?? ""}
                metadata={
                  preview &&
                  (preview.tags.length > 0 || preview.aliases.length > 0) ? (
                    <List.Item.Detail.Metadata>
                      {preview.tags.length > 0 && (
                        <List.Item.Detail.Metadata.TagList title="Tags">
                          {preview.tags.map((tag) => (
                            <List.Item.Detail.Metadata.TagList.Item
                              key={tag}
                              text={tag}
                            />
                          ))}
                        </List.Item.Detail.Metadata.TagList>
                      )}
                      {preview.aliases.map((alias) => (
                        <List.Item.Detail.Metadata.Label
                          key={alias}
                          title="Alias"
                          text={alias}
                        />
                      ))}
                    </List.Item.Detail.Metadata>
                  ) : null
                }
              />
            }
            actions={
              <ActionPanel>
                <Action
                  title="Quick Edit in Rex"
                  icon={Icon.Pencil}
                  onAction={() => openInRex(note)}
                />
                <Action.Open
                  title="Open in Obsidian"
                  icon={Icon.AppWindow}
                  target={`obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(
                    note.relativePath,
                  )}`}
                  shortcut={Keyboard.Shortcut.Common.Open}
                />
                <Action.CopyToClipboard
                  title="Copy Wikilink"
                  content={`[[${note.title}]]`}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "l" }}
                />
                <Action
                  title="Copy Path"
                  icon={Icon.Link}
                  onAction={() => Clipboard.copy(note.fullPath)}
                  shortcut={Keyboard.Shortcut.Common.Copy}
                />
                <Action.ShowInFinder
                  path={note.fullPath}
                  shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
                />
              </ActionPanel>
            }
          />
        );
      })}
    </List>
  );
}
