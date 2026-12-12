import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Action,
  ActionPanel,
  Icon,
  Keyboard,
  List,
  Toast,
  closeMainWindow,
  getPreferenceValues,
  showToast,
} from "@raycast/api";
import * as path from "node:path";
import { quickEdit } from "./lib/rex";
import {
  errorMessage,
  expandHome,
  keywordsFor,
  readPreview,
  scanVault,
  type NotePreview,
  type VaultNote,
} from "./lib/vault";

const TRUNCATION_NOTICE =
  "\n\n---\n*Preview truncated at 64 KB. Press Enter to edit the full note.*";

export default function Command() {
  const preferences = getPreferenceValues<Preferences.SearchNotes>();
  const vaultPath = preferences.vaultPath;
  const vaultName =
    preferences.vaultName?.trim() ||
    path.basename(expandHome(vaultPath.trim()));

  const [notes, setNotes] = useState<VaultNote[]>([]);
  const [scanError, setScanError] = useState<string | undefined>(undefined);
  const [isScanning, setIsScanning] = useState(true);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [previews, setPreviews] = useState<Record<string, NotePreview>>({});
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const previewsRef = useRef<Record<string, NotePreview>>({});
  const openingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setIsScanning(true);
    setScanError(undefined);
    previewsRef.current = {};
    setPreviews({});

    scanVault(vaultPath)
      .then((found) => {
        if (cancelled) return;
        setNotes(found);
        setSelectedId(found[0]?.relativePath);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = errorMessage(error);
        setNotes([]);
        setSelectedId(undefined);
        setScanError(message);
        showToast(Toast.Style.Failure, "Cannot read the vault", message);
      })
      .finally(() => {
        if (!cancelled) setIsScanning(false);
      });
    return () => {
      cancelled = true;
    };
  }, [vaultPath]);

  const items = useMemo(
    () => notes.map((note) => ({ note, keywords: keywordsFor(note) })),
    [notes],
  );

  const selectedNote = useMemo(
    () => notes.find((note) => note.relativePath === selectedId),
    [notes, selectedId],
  );

  // Read the body only for the highlighted note, and ignore late answers from
  // notes the cursor has already left.
  useEffect(() => {
    if (selectedNote === undefined) {
      setIsPreviewLoading(false);
      return;
    }
    const key = selectedNote.relativePath;
    if (previewsRef.current[key] !== undefined) {
      setIsPreviewLoading(false);
      return;
    }

    let cancelled = false;
    setIsPreviewLoading(true);
    readPreview(selectedNote)
      .then((preview) => {
        if (cancelled) return;
        previewsRef.current[key] = preview;
        setPreviews((current) => ({ ...current, [key]: preview }));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        showToast(
          Toast.Style.Failure,
          "Cannot read the note",
          errorMessage(error),
        );
      })
      .finally(() => {
        if (!cancelled) setIsPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedNote]);

  const openInRex = useCallback(
    async (note: VaultNote) => {
      if (openingRef.current) return;
      openingRef.current = true;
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
      } catch (error: unknown) {
        toast.style = Toast.Style.Failure;
        toast.title = "Failed to open note in Rex";
        toast.message = errorMessage(error);
      } finally {
        openingRef.current = false;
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
      isShowingDetail={items.length > 0}
      searchBarPlaceholder="Search vault notes..."
      onSelectionChange={(id) => setSelectedId(id ?? undefined)}
    >
      {!isScanning && items.length === 0 ? (
        <List.EmptyView
          icon={scanError ? Icon.ExclamationMark : Icon.Document}
          title={
            scanError ? "Cannot read the vault" : "No Markdown notes found"
          }
          description={scanError ?? `No .md files were found in ${vaultPath}.`}
        />
      ) : null}
      {items.map(({ note, keywords }) => {
        const preview = previews[note.relativePath];
        const isSelected = note.relativePath === selectedId;
        const markdown = preview
          ? preview.truncated
            ? `${preview.markdown}${TRUNCATION_NOTICE}`
            : preview.markdown
          : "";
        return (
          <List.Item
            key={note.relativePath}
            id={note.relativePath}
            title={note.title}
            subtitle={note.folder}
            keywords={keywords}
            detail={
              <List.Item.Detail
                isLoading={isSelected && isPreviewLoading}
                markdown={markdown}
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
                <Action.CopyToClipboard
                  title="Copy Path"
                  icon={Icon.Link}
                  content={note.fullPath}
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
