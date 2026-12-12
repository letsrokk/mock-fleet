import { useEffect, useMemo, useRef, useState } from "react";
import refreshIcon from "./assets/refresh.svg";
import trashIcon from "./assets/trash.svg";
import pinIcon from "./assets/pin.svg";
import pinnedIcon from "./assets/pin-filled.svg";
import {
  draftFromConfig,
  emptyConfig,
  emptyUserConfig,
  emptyDraft,
  groupOptions,
  hasOption,
  incompatibleDraftOptionNames,
  numberInputAttributes,
  optionsFromDraft,
  resourceSummary,
  resourcesFromDraft,
  type ConfigData,
  type DraftConfig,
  type OptionDefinition
} from "./configOptions";
import {
  LatestConfigRequest,
  loadConfigView,
  loadEditorCatalog
} from "./configCatalog";
import { exportMockConfigs, parseMockConfigs, type MockConfigExport } from "./configTransfer";
import { OptionCatalogPresentation } from "./optionCatalogPresentation";
import { mockStatusPresentation, type MockStatus } from "./mockStatus";
import {
  configMutation,
  errorMessage,
  isActiveLifecycle,
  lifecycleLabel,
  wireMockVersionOptions,
  type ApplyMode,
  type ConfigMutationResult,
  type ConfigView,
  type MockConfigView,
  type OptionCatalogView,
  type RoutingView
} from "./apiContracts";

type MockRow = {
  mockId: string;
  podName: string | null;
  status: MockStatus;
  pinned: boolean;
  message: string | null;
};

type ConfirmDialogState = {
  title: string;
  body: string;
  confirmLabel: string;
  secondaryLabel?: string;
  danger: boolean;
  onConfirm: () => void | Promise<void>;
  onSecondary?: () => void | Promise<void>;
};

type MappingsView = {
  enabled: boolean;
  mockIds: string[];
  routing: RoutingView;
  error?: string | null;
};

type MappingFileNode = {
  name: string;
  path: string;
  directory: boolean;
  children: MappingFileNode[];
};

type ConfigCatalogState = {
  configView: ConfigView;
  optionCatalog: OptionCatalogView | null;
};

const MOCKS_API_PATH = "/__fleet/api/mocks";
const MOCKS_STREAM_PATH = `${MOCKS_API_PATH}/stream`;
const CONFIG_API_PATH = "/__fleet/api/config";
const MAPPINGS_API_PATH = "/__fleet/api/mappings";
const RESOURCE_GROUP_NAME = "Resources";
const ADVANCED_ARGS_GROUP_NAME = "Advanced args";
const SUMMARY_GROUP_NAME = "Summaries";
const OPTION_GROUP_COLLAPSE_STORAGE_KEY = "mock-fleet.config.collapsedOptionGroups";
const RESOURCE_KEYS = ["cpu", "memory"];
const VALID_MOCK_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MOCK_ID_VALIDATION_MESSAGE =
  "Mock id must contain 1-63 lowercase letters, numbers, or hyphens, and must start and end with a letter or number.";

type Tab = "mocks" | "config" | "mappings";

export default function App() {
  const [activeTab, setActiveTab] = useState<Tab>(() => tabFromHash());
  const [rows, setRows] = useState<MockRow[]>([]);
  const [configCatalogState, setConfigCatalogState] = useState<ConfigCatalogState | null>(null);
  const configView = configCatalogState?.configView ?? null;
  const optionCatalog = configCatalogState?.optionCatalog ?? null;
  const [mappingsView, setMappingsView] = useState<MappingsView>({
    enabled: false,
    mockIds: [],
    routing: defaultRoutingView()
  });
  const [mappingsLoaded, setMappingsLoaded] = useState(false);
  const [mappingsStatusError, setMappingsStatusError] = useState<string | null>(null);
  const [mappingsTree, setMappingsTree] = useState<MappingFileNode | null>(null);
  const [collapsedMappingPaths, setCollapsedMappingPaths] = useState<Set<string>>(() => new Set());
  const [collapsedOptionGroups, setCollapsedOptionGroups] = useState<Set<string>>(
    () => readStoredSet(OPTION_GROUP_COLLAPSE_STORAGE_KEY) ?? new Set()
  );
  const [selectedMockId, setSelectedMockId] = useState<string | null>(null);
  const [selectedMappingsMockId, setSelectedMappingsMockId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftConfig>(emptyDraft());
  const [draftWireMockVersion, setDraftWireMockVersion] = useState<string | null>(null);
  const [activeMocksFilter, setActiveMocksFilter] = useState("");
  const [mockIdFilter, setMockIdFilter] = useState("");
  const [loadingMocks, setLoadingMocks] = useState(true);
  const [sseConnected, setSseConnected] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [loadingMappings, setLoadingMappings] = useState(false);
  const [loadingMappingsTree, setLoadingMappingsTree] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinningMockId, setPinningMockId] = useState<string | null>(null);
  const [busyMockId, setBusyMockId] = useState<string | null>(null);
  const [busyMappingPath, setBusyMappingPath] = useState<string | null>(null);
  const [busyMappingFolder, setBusyMappingFolder] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [configDirty, setConfigDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const importAllInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const toastTimerRef = useRef<number | null>(null);
  const optionCollapseStateReadyRef = useRef(hasStoredSet(OPTION_GROUP_COLLAPSE_STORAGE_KEY));
  const configRequestRef = useRef(new LatestConfigRequest());
  const mappingsTreeRequestRef = useRef(new LatestConfigRequest());
  const selectedMappingsMockIdRef = useRef<string | null>(null);

  const selectedMock = useMemo(
    () => configView?.mocks.find((mock) => mock.mockId === selectedMockId) ?? null,
    [configView, selectedMockId]
  );
  async function loadConfig(showSpinner: boolean) {
    const request = configRequestRef.current.begin();
    if (showSpinner) {
      setLoadingConfig(true);
    } else {
      setRefreshing(true);
    }

    try {
      const data = normalizeConfigView(await loadConfigView() as ConfigView & { routing?: RoutingView });
      if (!configRequestRef.current.isCurrent(request)) {
        return;
      }
      const preserveDraft = configDirty && selectedMockId !== null;
      const nextData = preserveDraft && selectedMockId && !data.mockIds.includes(selectedMockId)
        ? withLocalMock(data, selectedMockId)
        : data;
      const nextSelected = selectedMockId && nextData.mockIds.includes(selectedMockId)
        ? selectedMockId
        : null;
      const loaded = await loadEditorCatalog(
        nextData,
        nextSelected,
        preserveDraft ? draftWireMockVersion : undefined
      );
      if (!configRequestRef.current.isCurrent(request)) {
        return;
      }
      const { target, catalog } = loaded;
      setConfigCatalogState({ configView: nextData, optionCatalog: catalog });
      setSelectedMockId(nextSelected);
      if (nextSelected && catalog && !preserveDraft) {
        const mock = nextData.mocks.find((item) => item.mockId === nextSelected);
        setDraft(draftFromConfig(mock?.effective ?? emptyConfig(), catalog.options, mock?.baseline));
        setDraftWireMockVersion(target.draftWireMockVersion);
        setConfigDirty(false);
      } else if (nextSelected === null) {
        setDraft(emptyDraft());
        setDraftWireMockVersion(null);
        setConfigDirty(false);
      }
      setError(null);
    } catch (loadError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(loadError instanceof Error ? loadError.message : "Unable to load config.");
      }
    } finally {
      if (mountedRef.current) {
        setLoadingConfig(false);
        setRefreshing(false);
      }
    }
  }

  async function loadOptionCatalog(version: string | null) {
    if (!configView || !selectedMockId) {
      return;
    }
    const request = configRequestRef.current.begin();
    try {
      const { catalog } = await loadEditorCatalog(configView, selectedMockId, version);
      if (configRequestRef.current.isCurrent(request)) {
        setConfigCatalogState((current) => current ? { ...current, optionCatalog: catalog } : current);
        setError(null);
      }
    } catch (loadError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(loadError instanceof Error ? loadError.message : "Unable to load WireMock option catalog.");
      }
    }
  }

  async function applyConfigSelection(data: ConfigView, mockId: string | null, existingRequest?: number) {
    const request = existingRequest ?? configRequestRef.current.begin();
    if (!configRequestRef.current.isCurrent(request)) {
      return false;
    }
    try {
      const { target, catalog } = await loadEditorCatalog(data, mockId, undefined);
      if (!configRequestRef.current.isCurrent(request)) {
        return false;
      }
      setConfigCatalogState({ configView: data, optionCatalog: catalog });
      setSelectedMockId(mockId);
      const mock = mockId === null ? null : data.mocks.find((item) => item.mockId === mockId);
      setDraft(catalog ? draftFromConfig(mock?.effective ?? emptyConfig(), catalog.options, mock?.baseline) : emptyDraft());
      setDraftWireMockVersion(target?.draftWireMockVersion ?? null);
      setConfigDirty(false);
      setError(null);
      return true;
    } catch (loadError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(loadError instanceof Error ? loadError.message : "Unable to load WireMock option catalog.");
      }
      return false;
    }
  }

  async function loadMappingsStatus() {
    try {
      const response = await fetch(`${MAPPINGS_API_PATH}/status`);
      if (!response.ok) {
        throw new Error(await errorMessage(response, "Unable to load mappings storage status."));
      }
      const data = normalizeMappingsView((await response.json()) as MappingsView);
      setMappingsView((current) => ({ ...current, enabled: data.enabled, routing: data.routing }));
      setMappingsLoaded(true);
    } catch (loadError) {
      setMappingsLoaded(true);
      setMappingsStatusError(loadError instanceof Error ? loadError.message : "Unable to load mappings storage status.");
    }
  }

  async function loadMappings(showSpinner: boolean) {
    if (showSpinner) {
      setLoadingMappings(true);
    } else if (activeTab === "mappings") {
      setRefreshing(true);
    }

    try {
      const response = await fetch(MAPPINGS_API_PATH);
      if (!response.ok) {
        throw new Error(await errorMessage(response, `Unable to load mappings (${response.status})`));
      }
      const data = normalizeMappingsView((await response.json()) as MappingsView & { routing?: RoutingView });
      const currentSelected = selectedMappingsMockIdRef.current;
      const nextSelected = currentSelected && data.mockIds.includes(currentSelected)
        ? currentSelected
        : null;
      setMappingsView(data);
      setMappingsLoaded(true);
      setMappingsStatusError(data.error ?? null);
      selectedMappingsMockIdRef.current = nextSelected;
      setSelectedMappingsMockId(nextSelected);
      if (!data.enabled || nextSelected === null) {
        mappingsTreeRequestRef.current.invalidate();
        setLoadingMappingsTree(false);
        setMappingsTree(null);
        setCollapsedMappingPaths(new Set());
      } else {
        await loadMappingsTree(nextSelected, false);
      }
      setError(null);
    } catch (loadError) {
      const message = loadError instanceof Error ? loadError.message : "Unable to load mappings.";
      setMappingsLoaded(true);
      setMappingsStatusError(message);
      setError(message);
    } finally {
      if (mountedRef.current) {
        setLoadingMappings(false);
        setRefreshing(false);
      }
    }
  }

  async function loadMappingsTree(mockId: string, showSpinner: boolean) {
    const request = mappingsTreeRequestRef.current.begin();
    if (showSpinner) {
      setLoadingMappingsTree(true);
    }

    try {
      const response = await fetch(`${MAPPINGS_API_PATH}/${encodeURIComponent(mockId)}/tree`);
      if (!response.ok) {
        throw new Error(await errorMessage(response, `Unable to load mappings for '${mockId}'.`));
      }
      const data = (await response.json()) as MappingFileNode;
      if (!mappingsTreeRequestRef.current.isCurrent(request)) {
        return;
      }
      setMappingsTree(data);
      setCollapsedMappingPaths(new Set());
      setError(null);
    } catch (loadError) {
      if (!mappingsTreeRequestRef.current.isCurrent(request)) {
        return;
      }
      setMappingsTree(null);
      setCollapsedMappingPaths(new Set());
      setError(loadError instanceof Error ? loadError.message : "Unable to load mappings tree.");
    } finally {
      if (mountedRef.current && mappingsTreeRequestRef.current.isCurrent(request)) {
        setLoadingMappingsTree(false);
      }
    }
  }

  async function togglePin(row: MockRow) {
    setPinningMockId(row.mockId);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`${MOCKS_API_PATH}/${encodeURIComponent(row.mockId)}/pin`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !row.pinned })
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, `Unable to change pin for '${row.mockId}'.`));
      }
      const result = await response.json() as { pinned: boolean };
      setRows((currentRows) => currentRows.map((current) => current.mockId === row.mockId
        ? { ...current, pinned: result.pinned }
        : current));
      showToast(`${result.pinned ? "Pinned" : "Unpinned"} mock '${row.mockId}'.`);
    } catch (pinError) {
      setError(pinError instanceof Error ? pinError.message : "Unable to change pin.");
    } finally {
      setPinningMockId(null);
    }
  }

  async function killMock(mockId: string) {
    setBusyMockId(mockId);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch(`${MOCKS_API_PATH}/${encodeURIComponent(mockId)}`, {
        method: "DELETE"
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, `Unable to delete mock '${mockId}'.`));
      }
      setRows((currentRows) => currentRows.filter((row) => row.mockId !== mockId));
      showToast(`Deleted mock '${mockId}'.`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to delete mock.");
    } finally {
      setBusyMockId(null);
    }
  }

  function exportConfig(mockId?: string) {
    if (!configView) return;
    try {
      const mocks = exportMockConfigs(configView, mockId);
      const url = URL.createObjectURL(new Blob([JSON.stringify(mocks, null, 2) + "\n"], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = mockId ? `${mockId}-config.json` : "mock-fleet-config.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export config.");
    }
  }

  async function requestImportConfig(file: File, targetMockId?: string) {
    try {
      const mocks = parseMockConfigs(await file.text(), targetMockId);
      if (mocks.length === 0) {
        showToast("No mock configurations to import.");
        return;
      }
      setError(null);
      setConfirmDialog({
        title: "Import mock config?",
        body: `Replace saved overrides or create configs for: ${mocks.map((mock) => mock.mockId).join(", ")}. Other saved mocks are preserved. Changes apply to future pods only; active pods will not restart.${configDirty ? " Unsaved editor changes will be discarded." : ""}`,
        confirmLabel: "Import",
        danger: false,
        onConfirm: () => importConfig(mocks)
      });
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Unable to read config file.");
    }
  }

  async function importConfig(mocks: MockConfigExport[]) {
    if (!configView) return;
    const request = configRequestRef.current.begin();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`${CONFIG_API_PATH}/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resourceVersion: configView.resourceVersion, mocks })
      });
      if (!response.ok) throw new Error(await errorMessage(response, "Unable to import config."));
      const data = normalizeConfigView(await response.json() as ConfigView);
      const nextSelected = selectedMockId && data.mockIds.includes(selectedMockId)
        ? selectedMockId : mocks[0].mockId;
      if (await applyConfigSelection(data, nextSelected, request)) {
        showToast(`Imported ${mocks.length} mock configuration${mocks.length === 1 ? "" : "s"}. Changes apply to future pods.`);
      }
    } catch (importError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(importError instanceof Error ? importError.message : "Unable to import config.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function saveConfig(applyMode: ApplyMode) {
    if (!selectedMockId || !configView) {
      return;
    }

    const request = configRequestRef.current.begin();
    const nextOptions = optionsFromDraft(draft, optionCatalog?.options ?? [], selectedMock?.baseline ?? emptyConfig());

    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`${CONFIG_API_PATH}/${encodeURIComponent(selectedMockId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceVersion: configView.resourceVersion,
          options: nextOptions,
          resources: resourcesFromDraft(draft, selectedMock?.baseline ?? emptyConfig()),
          wireMockVersion: draftWireMockVersion,
          applyMode
        })
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, "Unable to save config."));
      }
      const mutation = configMutation((await response.json()) as ConfigMutationResult);
      const data = normalizeConfigView(mutation.config);
      if (await applyConfigSelection(data, selectedMockId, request)) {
        showToast(configMutationToast("Saved config", selectedMockId, mutation.apply.lifecycle));
      }
    } catch (saveError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(saveError instanceof Error ? saveError.message : "Unable to save config.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteOverride(applyMode: ApplyMode) {
    if (!selectedMockId || !configView) {
      return;
    }
    const request = configRequestRef.current.begin();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`${CONFIG_API_PATH}/${encodeURIComponent(selectedMockId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resourceVersion: configView.resourceVersion, applyMode })
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, "Unable to delete override."));
      }
      const mutation = configMutation((await response.json()) as ConfigMutationResult);
      const data = normalizeConfigView(mutation.config);
      const nextSelected = data.mockIds.includes(selectedMockId) ? selectedMockId : data.mockIds[0] ?? null;
      if (await applyConfigSelection(data, nextSelected, request)) {
        showToast(configMutationToast("Deleted override", selectedMockId, mutation.apply.lifecycle));
      }
    } catch (deleteError) {
      if (configRequestRef.current.isCurrent(request)) {
        setError(deleteError instanceof Error ? deleteError.message : "Unable to delete override.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function deleteMappingFile(path: string) {
    if (!selectedMappingsMockId) {
      return;
    }
    setBusyMappingPath(path);
    setError(null);
    try {
      const response = await fetch(mappingFileUrl(selectedMappingsMockId, path), {
        method: "DELETE"
      });
      if (!response.ok) {
        await loadMappingsTree(selectedMappingsMockId, false);
        throw new Error(await errorMessage(response, "Unable to delete mapping file."));
      }
      await loadMappingsTree(selectedMappingsMockId, false);
      showToast(`Deleted mapping file '${path}'.`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to delete mapping file.");
    } finally {
      setBusyMappingPath(null);
    }
  }

  async function deleteMappingFolder(mockId: string) {
    setBusyMappingFolder(mockId);
    setError(null);
    try {
      const response = await fetch(mappingFolderUrl(mockId), {
        method: "DELETE"
      });
      if (!response.ok) {
        await loadMappings(false);
        throw new Error(await errorMessage(response, "Unable to delete mappings folder."));
      }
      await loadMappings(false);
      selectedMappingsMockIdRef.current = null;
      setSelectedMappingsMockId(null);
      setMappingsTree(null);
      showToast(`Deleted mappings folder '${mockId}'.`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to delete mappings folder.");
    } finally {
      setBusyMappingFolder(null);
    }
  }

  function addMockId() {
    const mockId = mockIdFilter.trim();
    if (!mockId || !configView) {
      return;
    }
    if (!VALID_MOCK_ID.test(mockId)) {
      setError(MOCK_ID_VALIDATION_MESSAGE);
      return;
    }
    setError(null);
    if (configView.mockIds.includes(mockId)) {
      void applyConfigSelection(configView, mockId);
      return;
    }
    const data = withLocalMock(configView, mockId);
    void applyConfigSelection(data, mockId).then((applied) => {
      if (applied) {
        setConfigDirty(true);
      }
    });
  }

  function selectMock(mockId: string) {
    if (configView) {
      void applyConfigSelection(configView, mockId);
    }
  }

  function selectMappingsMock(mockId: string) {
    selectedMappingsMockIdRef.current = mockId;
    setSelectedMappingsMockId(mockId);
    setCollapsedMappingPaths(new Set());
    void loadMappingsTree(mockId, true);
  }

  function selectTab(tab: Tab) {
    if (tab === "mappings" && mappingsLoaded && !mappingsView.enabled && !mappingsStatusError) {
      return;
    }
    const nextHash = tabHash(tab);
    if (window.location.hash === nextHash) {
      setActiveTab(tab);
      return;
    }
    window.location.hash = nextHash;
  }

  function resetDraft() {
    if (!selectedMock || !configView) {
      return;
    }
    void applyConfigSelection(configView, selectedMock.mockId);
  }

  function requestKillMock(mockId: string) {
    setConfirmDialog({
      title: "Delete active mock?",
      body: `Delete active mock '${mockId}' and its running pod? The next request can recreate it.`,
      confirmLabel: "Delete mock",
      danger: true,
      onConfirm: () => killMock(mockId)
    });
  }

  function requestResetConfig() {
    if (!selectedMockId) {
      return;
    }
    setConfirmDialog({
      title: "Reset mock config?",
      body: `Discard unsaved config changes for '${selectedMockId}' and restore the saved override values?`,
      confirmLabel: "Reset",
      danger: false,
      onConfirm: resetDraft
    });
  }

  function requestSaveConfig() {
    if (!selectedMock || !isActiveLifecycle(selectedMock.lifecycle)) {
      void saveConfig("futureOnly");
      return;
    }
    setConfirmDialog({
      title: "Apply config to active mock?",
      body: `Mock '${selectedMock.mockId}' has an active pod. Apply these changes only to future pods, or restart the active pod so the next request uses the new config?`,
      confirmLabel: "Apply and restart active pod",
      secondaryLabel: "Apply to future pods",
      danger: false,
      onConfirm: () => saveConfig("restartActive"),
      onSecondary: () => saveConfig("futureOnly")
    });
  }

  function requestDeleteOverride() {
    if (!selectedMockId) {
      return;
    }
    if (selectedMock && isActiveLifecycle(selectedMock.lifecycle)) {
      setConfirmDialog({
        title: "Delete config for active mock?",
        body: `Mock '${selectedMock.mockId}' has an active pod. Delete the override only for future pods, or restart the active pod so the next request uses the updated config?`,
        confirmLabel: "Delete and restart active pod",
        secondaryLabel: "Delete for future pods",
        danger: true,
        onConfirm: () => deleteOverride("restartActive"),
        onSecondary: () => deleteOverride("futureOnly")
      });
      return;
    }
    setConfirmDialog({
      title: "Delete mock config?",
      body: `Delete the saved config override for '${selectedMockId}' from the user ConfigMap?`,
      confirmLabel: "Delete config",
      danger: true,
      onConfirm: () => deleteOverride("futureOnly")
    });
  }

  function requestDeleteMappingFile(node: MappingFileNode) {
    if (!selectedMappingsMockId || node.directory) {
      return;
    }
    setConfirmDialog({
      title: "Delete mapping file?",
      body: `Delete '${node.path}' from mappings for '${selectedMappingsMockId}'?`,
      confirmLabel: "Delete file",
      danger: true,
      onConfirm: () => deleteMappingFile(node.path)
    });
  }

  function requestDeleteMappingFolder() {
    if (!selectedMappingsMockId) {
      return;
    }
    const mockId = selectedMappingsMockId;
    setConfirmDialog({
      title: "Delete mappings folder?",
      body: `Delete all persisted mapping files for '${mockId}'? This does not delete the active mock or its configuration.`,
      confirmLabel: "Delete folder",
      danger: true,
      onConfirm: () => deleteMappingFolder(mockId)
    });
  }

  function openMappingFile(node: MappingFileNode) {
    if (!selectedMappingsMockId || node.directory) {
      return;
    }
    window.open(mappingFileUrl(selectedMappingsMockId, node.path), "_blank", "noopener,noreferrer");
  }

  function toggleMappingFolder(path: string) {
    setCollapsedMappingPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }

  function expandAllMappingFolders() {
    setCollapsedMappingPaths(new Set());
  }

  function collapseAllMappingFolders() {
    if (!mappingsTree) {
      return;
    }
    setCollapsedMappingPaths(collectDirectoryPaths(mappingsTree));
  }

  function toggleOptionGroup(group: string) {
    setCollapsedOptionGroups((current) => {
      const next = new Set(current);
      if (next.has(group)) {
        next.delete(group);
      } else {
        next.add(group);
      }
      return next;
    });
  }

  function expandAllOptionGroups() {
    setCollapsedOptionGroups(new Set());
  }

  function collapseAllOptionGroups() {
    if (!optionCatalog) {
      return;
    }
    setCollapsedOptionGroups(new Set(optionGroupNames(optionCatalog.options)));
  }

  async function confirmAction() {
    if (!confirmDialog) {
      return;
    }
    setConfirming(true);
    try {
      await confirmDialog.onConfirm();
      setConfirmDialog(null);
    } finally {
      setConfirming(false);
    }
  }

  async function confirmSecondaryAction() {
    if (!confirmDialog?.onSecondary) {
      return;
    }
    setConfirming(true);
    try {
      await confirmDialog.onSecondary();
      setConfirmDialog(null);
    } finally {
      setConfirming(false);
    }
  }

  function showToast(nextMessage: string) {
    setMessage(nextMessage);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setMessage(null);
      toastTimerRef.current = null;
    }, 2600);
  }

  useEffect(() => {
    mountedRef.current = true;

    function syncTabFromHash() {
      setActiveTab(tabFromHash());
    }

    window.addEventListener("hashchange", syncTabFromHash);
    syncTabFromHash();
    void loadMappingsStatus();

    return () => {
      mountedRef.current = false;
      window.removeEventListener("hashchange", syncTabFromHash);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setLoadingMocks(true);
    setSseConnected(false);
    const eventSource = new EventSource(MOCKS_STREAM_PATH);

    eventSource.onopen = () => {
      if (mountedRef.current) {
        setSseConnected(true);
        setError(null);
      }
    };

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as MockRow[];
        if (mountedRef.current) {
          setRows(data);
          setLoadingMocks(false);
          setError(null);
        }
      } catch {
        if (mountedRef.current) {
          setError("Unable to read active mocks stream.");
          setLoadingMocks(false);
        }
      }
    };

    eventSource.onerror = () => {
      if (mountedRef.current) {
        setSseConnected(false);
        setLoadingMocks(false);
      }
    };

    return () => {
      eventSource.close();
      if (mountedRef.current) {
        setSseConnected(false);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab === "config" && configView === null) {
      void loadConfig(true);
    }
  }, [activeTab, configView]);

  useEffect(() => {
    if (configView === null || optionCatalog === null || optionCollapseStateReadyRef.current) {
      return;
    }
    setCollapsedOptionGroups(new Set(optionGroupNames(optionCatalog.options)));
    optionCollapseStateReadyRef.current = true;
  }, [configView, optionCatalog]);

  useEffect(() => {
    if (configView === null || optionCatalog === null || !optionCollapseStateReadyRef.current) {
      return;
    }
    writeStoredSet(OPTION_GROUP_COLLAPSE_STORAGE_KEY, collapsedOptionGroups);
  }, [collapsedOptionGroups, configView, optionCatalog]);

  useEffect(() => {
    if (activeTab === "mappings") {
      void loadMappings(true);
    }
  }, [activeTab]);

  useEffect(() => {
    if (!confirmDialog) {
      return;
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !confirming) {
        setConfirmDialog(null);
      }
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [confirmDialog, confirming]);

  return (
    <main className="shell">
      {message ? <div className="toast success" role="status">{message}</div> : null}
      {confirmDialog ? renderConfirmDialog() : null}

      <header className="app-header">
        <div className="brand-row">
          <div className="brand">
            <img className="brand-mark" src="./favicon.svg" alt="" aria-hidden="true" />
            <span>Mock Fleet</span>
          </div>
          <span className="brand-context">WireMock control plane</span>
        </div>
        <div className="page-bar">
          <div className="page-copy">
            <h1>{tabTitle(activeTab)}</h1>
            <p className="subtitle">{tabSubtitle(activeTab, mappingsView.enabled)}</p>
          </div>
          <div className="tabs" role="group" aria-label="Mock Fleet views">
            <button
              className={activeTab === "mocks" ? "tab active" : "tab"}
              onClick={() => selectTab("mocks")}
              aria-label="Active Mocks"
              aria-pressed={activeTab === "mocks"}
            >
              Mocks
            </button>
            <button
              className={activeTab === "config" ? "tab active" : "tab"}
              onClick={() => selectTab("config")}
              aria-label="Configuration"
              aria-pressed={activeTab === "config"}
            >
              Config
            </button>
            <button
              className={activeTab === "mappings" ? "tab active" : "tab"}
              onClick={() => selectTab("mappings")}
              disabled={mappingsLoaded && !mappingsView.enabled && !mappingsStatusError}
              title={mappingsTabTitle(mappingsLoaded, mappingsView.enabled, mappingsStatusError)}
              aria-label="Persisted Mappings"
              aria-pressed={activeTab === "mappings"}
            >
              Mappings
            </button>
          </div>
        </div>
      </header>

      {error ? <p className="notice error" role="alert">{error}</p> : null}

      {activeTab === "mocks" ? renderMocksPanel() : null}
      {activeTab === "config" ? renderConfigPanel() : null}
      {activeTab === "mappings" ? renderMappingsPanel() : null}
      <footer className="version-footer" aria-label="Application version">
        <span>Version <span className="mono">{__APP_VERSION__}</span></span>
        <a href="/__fleet/api/openapi?format=json" target="_blank" rel="noreferrer">OpenAPI</a>
        <a href="/__fleet/api/swagger-ui" target="_blank" rel="noreferrer">Swagger UI</a>
      </footer>
    </main>
  );

  function renderMocksPanel() {
    const filteredRows = rows.filter((row) =>
      matchesMockFilter(row.mockId, activeMocksFilter) ||
      matchesMockFilter(row.podName ?? "", activeMocksFilter) ||
      matchesMockFilter(row.status, activeMocksFilter) ||
      matchesMockFilter(row.message ?? "", activeMocksFilter)
    );
    const hasFilter = activeMocksFilter.trim().length > 0;

    return (
      <section className="panel">
        <div className="panel-header">
          <span>{hasFilter ? `${filteredRows.length} of ${rows.length} mocks` : `${rows.length} mocks`}</span>
          <span
            className={`sse-status ${sseConnected ? "connected" : "waiting"}`}
            aria-label={sseConnected ? "SSE connected" : "SSE waiting for connection"}
          >
            SSE
          </span>
        </div>
        <div className="filter-row">
          <input
            value={activeMocksFilter}
            onChange={(event) => setActiveMocksFilter(event.target.value)}
            placeholder="Filter mocks"
            aria-label="Filter mocks"
          />
        </div>

        {loadingMocks ? <p className="state">Loading mocks...</p> : null}
        {!loadingMocks && rows.length === 0 ? (
          <div className="empty-state">
            <strong>No mocks</strong>
            <span>Send a request through the proxy to start a mock pod.</span>
          </div>
        ) : null}
        {!loadingMocks && rows.length > 0 && filteredRows.length === 0 ? (
          <p className="state">No mocks match the filter.</p>
        ) : null}

        {!loadingMocks && filteredRows.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>Mock ID</th>
                <th>Pod Name</th>
                <th>Status</th>
                <th aria-label="Actions"></th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const status = mockStatusPresentation(row.status, row.message);
                const canDelete = row.status === "RUNNING";
                return <tr key={row.mockId}>
                  <td className="mono" data-label="Mock ID">{row.mockId}</td>
                  <td className="mono" data-label="Pod Name">{row.podName ?? "Waiting for Kubernetes"}</td>
                  <td data-label="Status">
                    <span className={`mock-status-content ${status.className}`}>
                      <span className={`mock-status ${status.className}`}>{status.label}</span>
                      {status.detail ? <span className="mock-status-detail" title={status.detail}>{status.detail}</span> : null}
                    </span>
                  </td>
                  <td className="actions" data-label="Actions">
                    <button
                      className="pin-button"
                      onClick={() => togglePin(row)}
                      disabled={!canDelete || pinningMockId !== null || busyMockId === row.mockId}
                      aria-label={`${row.pinned ? "Unpin" : "Pin"} ${row.mockId}`}
                      aria-pressed={Boolean(row.pinned)}
                      aria-busy={pinningMockId === row.mockId}
                      title={row.pinned ? "Unpin to resume idle cleanup" : "Pin to prevent idle cleanup"}
                    >
                      <img src={row.pinned ? pinnedIcon : pinIcon} alt="" aria-hidden="true" className="pin-icon" />
                    </button>
                    <button
                      className={!canDelete ? "danger-button unavailable" : "danger-button"}
                      onClick={() => requestKillMock(row.mockId)}
                      disabled={!canDelete || busyMockId === row.mockId || pinningMockId === row.mockId}
                      aria-label={busyMockId === row.mockId
                        ? "Deleting"
                        : canDelete
                          ? `Delete ${row.mockId}`
                          : `${status.label} mock cannot be deleted`}
                    >
                      {busyMockId === row.mockId ? (
                        <span className="delete-spinner" aria-hidden="true"></span>
                      ) : (
                        <img src={trashIcon} alt="" aria-hidden="true" className="trash-icon" />
                      )}
                    </button>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
        ) : null}
      </section>
    );
  }

  function renderConfigPanel() {
    const catalog = optionCatalog;
    if (configView === null) {
      const unavailableStatus = loadingConfig
        ? "Loading configuration..."
        : "Configuration unavailable.";

      return (
        <section className="panel">
          <div className="panel-header">
            <span>{unavailableStatus}</span>
            <button
              className="panel-refresh-button"
              onClick={() => void loadConfig(false)}
              disabled={loadingConfig || refreshing}
              aria-label={refreshing ? "Refreshing configuration" : "Refresh configuration"}
            >
              {loadingConfig || refreshing ? (
                <span className="refresh-spinner" aria-hidden="true"></span>
              ) : (
                <img src={refreshIcon} alt="" aria-hidden="true" className="refresh-icon" />
              )}
            </button>
          </div>
          <p className="state">
            {loadingConfig ? "Loading mocks config..." : "Refresh to retry loading configuration."}
          </p>
        </section>
      );
    }

    const resourcesCollapsed = collapsedOptionGroups.has(RESOURCE_GROUP_NAME);
    const incompatibleOptions = selectedMock && catalog
      ? incompatibleDraftOptionNames(
        [...selectedMock.baseline.options, ...selectedMock.user.options, ...selectedMock.effective.options],
        draft,
        catalog.options,
        catalog.advancedOptionNames
      )
      : [];
    const advancedArgsCollapsed = collapsedOptionGroups.has(ADVANCED_ARGS_GROUP_NAME);
    const summariesCollapsed = collapsedOptionGroups.has(SUMMARY_GROUP_NAME);
    const filteredMockIds = configView.mockIds.filter((mockId) => matchesMockFilter(mockId, mockIdFilter));
    const hasConfigFilter = mockIdFilter.trim().length > 0;

    return (
      <section className="config-layout">
        <input type="file" accept=".json,application/json" hidden ref={importAllInputRef} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void requestImportConfig(file);
        }} />
        <input type="file" accept=".json,application/json" hidden ref={importInputRef} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file && selectedMockId) void requestImportConfig(file, selectedMockId);
        }} />
        <aside className="panel mock-list">
          <div className="panel-header">
            <span>
              {hasConfigFilter
                ? `${filteredMockIds.length} of ${configView.mockIds.length} mock ids`
                : `${configView.mockIds.length} mock ids`}
            </span>
            <span className="panel-header-actions">
              {configDirty ? <span className="panel-status">Unsaved changes</span> : null}
              <button
                className="panel-refresh-button"
                onClick={() => void loadConfig(false)}
                disabled={loadingConfig || refreshing}
                aria-label={refreshing ? "Refreshing configuration" : "Refresh configuration"}
              >
                {loadingConfig || refreshing ? (
                  <span className="refresh-spinner" aria-hidden="true"></span>
                ) : (
                  <img src={refreshIcon} alt="" aria-hidden="true" className="refresh-icon" />
                )}
              </button>
            </span>
          </div>
          <div className="config-transfer-actions">
            <button className="secondary-button" onClick={() => exportConfig()} disabled={saving}>Export all</button>
            <button className="secondary-button" onClick={() => importAllInputRef.current?.click()} disabled={saving}>Import all</button>
          </div>
          <div className="add-row">
            <input
              value={mockIdFilter}
              onChange={(event) => setMockIdFilter(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" ? addMockId() : undefined}
              placeholder="Filter or add mock-id"
              aria-label="Filter or add mock id"
            />
            <button className="primary-button" onClick={addMockId}>Add</button>
          </div>
          {configView.mockIds.length > 0 && filteredMockIds.length === 0 ? (
            <p className="state inline-state">No mock ids match the filter.</p>
          ) : null}
          <div className="mock-buttons">
            {filteredMockIds.map((mockId) => (
              <button
                key={mockId}
                className={selectedMockId === mockId ? "mock-button active" : "mock-button"}
                onClick={() => selectMock(mockId)}
              >
                <span className="mock-button-text">
                  <span className="mono">{mockId}</span>
                  <span className="mock-base-url">{mockBaseUrl(mockId, configView.routing)}</span>
                </span>
                {configView.mocks.find((mock) => mock.mockId === mockId)?.lifecycle !== "STOPPED" ? (
                  <span className="badge">{configView.mocks.find((mock) => mock.mockId === mockId)?.lifecycle.toLowerCase()}</span>
                ) : null}
              </button>
            ))}
          </div>
        </aside>

        <section className="panel editor-panel">
          {selectedMock && catalog ? (
            <>
              <div className="panel-header">
                <span className="mock-heading">
                  <span className="mono">{selectedMock.mockId}</span>
                  <a href={mockBaseUrl(selectedMock.mockId, configView.routing)} target="_blank" rel="noreferrer">
                    {mockBaseUrl(selectedMock.mockId, configView.routing)}
                  </a>
                </span>
                <span className="panel-status">{lifecycleLabel(selectedMock.lifecycle)}</span>
              </div>
              <div className="editor-body">
                <label className="form-section">
                  WireMock version
                  <select value={draftWireMockVersion ?? ""} onChange={(event) => {
                    const version = event.target.value || null;
                    setDraftWireMockVersion(version);
                    setConfigDirty(true);
                    void loadOptionCatalog(version);
                  }}>
                    <option value="">Inherit default ({configView.defaultVersion})</option>
                    {wireMockVersionOptions(configView.versions, selectedMock.wireMockVersion)
                      .map((version) => <option key={version.version} value={version.version}>
                        {version.version}{version.selectable ? "" : " (retained)"}
                      </option>)}
                  </select>
                  {selectedMock.runtimeVersion && selectedMock.runtimeVersion !== selectedMock.wireMockVersion ? (
                    <span className="option-description">Desired {selectedMock.wireMockVersion}; active runtime {selectedMock.runtimeVersion}.</span>
                  ) : null}
                </label>
                <div className="form-section">
                  <OptionCatalogPresentation
                    catalog={catalog}
                    toolbar={<div className="option-toolbar">
                      <button className="secondary-button small-button" type="button" onClick={expandAllOptionGroups}>
                        Expand all
                      </button>
                      <button className="secondary-button small-button" type="button" onClick={collapseAllOptionGroups}>
                        Collapse all
                      </button>
                    </div>}
                    renderOptions={(options) => <>
                    {groupOptions(options).map(([group, options]) => {
                      const collapsed = collapsedOptionGroups.has(group);
                      return (
                      <section className="option-group" key={group}>
                        <button
                          className="option-group-header"
                          type="button"
                          onClick={() => toggleOptionGroup(group)}
                          aria-expanded={!collapsed}
                        >
                          <span className="option-group-icon" aria-hidden="true">{collapsed ? ">" : "v"}</span>
                          <span>{group}</span>
                          <span className="option-group-count">{options.length}</span>
                        </button>
                        {!collapsed ? (
                          <div className="option-group-list">
                            {options.map((option) => renderOptionControl(option))}
                          </div>
                        ) : null}
                      </section>
                      );
                    })}
                    <section className="option-group" key={RESOURCE_GROUP_NAME}>
                      <button
                        className="option-group-header"
                        type="button"
                        onClick={() => toggleOptionGroup(RESOURCE_GROUP_NAME)}
                        aria-expanded={!resourcesCollapsed}
                      >
                        <span className="option-group-icon" aria-hidden="true">{resourcesCollapsed ? ">" : "v"}</span>
                        <span>{RESOURCE_GROUP_NAME}</span>
                        <span className="option-group-count">{RESOURCE_KEYS.length * 2}</span>
                      </button>
                      {!resourcesCollapsed ? (
                        <div className="resource-grid option-group-list">
                          <p className="option-description">
                            Only cpu and memory are accepted, within the cluster-owned request floor and limit ceiling.
                          </p>
                          {RESOURCE_KEYS.map((key) => (
                            <label key={`request-${key}`}>
                              Request {key}
                              <input
                                value={draft.requests[key] ?? ""}
                                onChange={(event) => setDraftField("requests", key, event.target.value)}
                                placeholder={key === "cpu" ? "0.5" : "512Mi"}
                              />
                            </label>
                          ))}
                          {RESOURCE_KEYS.map((key) => (
                            <label key={`limit-${key}`}>
                              Limit {key}
                              <input
                                value={draft.limits[key] ?? ""}
                                onChange={(event) => setDraftField("limits", key, event.target.value)}
                                placeholder={key === "cpu" ? "1" : "1Gi"}
                              />
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </section>
                    </>}
                  />
                </div>
                {incompatibleOptions.length > 0 ? <p className="notice warning" role="alert">
                  Unsupported by WireMock {catalog.wireMockVersion}: {incompatibleOptions.join(", ")}. Save is blocked; these options stay in your draft.
                </p> : null}

                <section className="option-group">
                  <button
                    className="option-group-header"
                    type="button"
                    onClick={() => toggleOptionGroup(ADVANCED_ARGS_GROUP_NAME)}
                    aria-expanded={!advancedArgsCollapsed}
                  >
                    <span className="option-group-icon" aria-hidden="true">{advancedArgsCollapsed ? ">" : "v"}</span>
                    <span>{ADVANCED_ARGS_GROUP_NAME}</span>
                    <span className="option-group-count">1</span>
                  </button>
                  {!advancedArgsCollapsed ? (
                    <label className="form-section option-group-list">
                      <textarea
                        value={draft.rawArgs}
                        onChange={(event) => {
                          setConfigDirty(true);
                          setDraft((current) => ({ ...current, rawArgs: event.target.value }));
                        }}
                        rows={4}
                        spellCheck={false}
                      />
                    </label>
                  ) : null}
                </section>

                <section className="option-group">
                  <button
                    className="option-group-header"
                    type="button"
                    onClick={() => toggleOptionGroup(SUMMARY_GROUP_NAME)}
                    aria-expanded={!summariesCollapsed}
                  >
                    <span className="option-group-icon" aria-hidden="true">{summariesCollapsed ? ">" : "v"}</span>
                    <span>{SUMMARY_GROUP_NAME}</span>
                    <span className="option-group-count">2</span>
                  </button>
                  {!summariesCollapsed ? (
                    <div className="summary-grid option-group-list">
                      <ConfigSummary title="Baseline" data={selectedMock.baseline} />
                      <ConfigSummary title="Effective" data={selectedMock.effective} />
                    </div>
                  ) : null}
                </section>
              </div>
              <div className="editor-actions">
                <button className="secondary-button" onClick={() => exportConfig(selectedMock.mockId)}
                  disabled={saving || !configView.savedMockIds.includes(selectedMock.mockId)}>Export</button>
                <button className="secondary-button" onClick={() => importInputRef.current?.click()} disabled={saving}>Import</button>
                <button
                  className="secondary-button"
                  onClick={requestResetConfig}
                  disabled={saving}
                >
                  Reset
                </button>
                <button className="danger-text-button" onClick={requestDeleteOverride} disabled={saving}>
                  Delete override
                </button>
                <button className="primary-button" onClick={requestSaveConfig}
                  disabled={saving || incompatibleOptions.length > 0 || catalog.wireMockVersion !== (draftWireMockVersion ?? configView.defaultVersion)}>
                  {saving ? "Saving..." : "Save"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="panel-header"><span>Mock configuration</span></div>
              <div className="editor-empty-state">
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M3 7h4m4 0h10M3 17h10m4 0h4M9 4v6m6 4v6" />
                  <circle cx="9" cy="7" r="2" />
                  <circle cx="15" cy="17" r="2" />
                </svg>
                <h2>Select a mock</h2>
                <p>Choose a mock from the list to view and edit its configuration.</p>
              </div>
            </>
          )}
        </section>
      </section>
    );
  }

  function renderMappingsEmptyState(title: string, description: string) {
    return (
      <div className="editor-empty-state">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z" />
        </svg>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
    );
  }

  function renderMappingsPanel() {
    if (!mappingsView.enabled) {
      return (
        <section className="panel">
          <div className="panel-header">
            <span>
              {loadingMappings
                ? "Checking mappings storage..."
                : mappingsStatusError ? "Mappings unavailable." : "Mappings storage disabled"}
            </span>
            <button
              className="panel-refresh-button"
              onClick={() => void loadMappings(false)}
              disabled={loadingMappings || refreshing}
              aria-label={refreshing ? "Refreshing mappings" : "Refresh mappings"}
            >
              {loadingMappings || refreshing ? (
                <span className="refresh-spinner" aria-hidden="true"></span>
              ) : (
                <img src={refreshIcon} alt="" aria-hidden="true" className="refresh-icon" />
              )}
            </button>
          </div>
          <p className="state">
            {mappingsStatusError
              ? "Refresh to retry loading mappings."
              : mappingsLoaded
              ? "Persistent mappings storage is disabled."
              : "Checking mappings storage..."}
          </p>
        </section>
      );
    }

    if (!loadingMappings && mappingsLoaded && !mappingsStatusError && mappingsView.mockIds.length === 0) {
      return (
        <section className="panel mappings-empty-panel">
          <div className="panel-header">
            <span>Mapping folders</span>
            <button
              className="panel-refresh-button"
              onClick={() => void loadMappings(false)}
              disabled={refreshing}
              aria-label={refreshing ? "Refreshing mappings" : "Refresh mappings"}
            >
              {refreshing ? (
                <span className="refresh-spinner" aria-hidden="true"></span>
              ) : (
                <img src={refreshIcon} alt="" aria-hidden="true" className="refresh-icon" />
              )}
            </button>
          </div>
          {renderMappingsEmptyState("No mapping folders yet",
            "Persist mappings in WireMock, then refresh this list to find them.")}
        </section>
      );
    }

    const filteredMockIds = mappingsView.mockIds.filter((mockId) => matchesMockFilter(mockId, mockIdFilter));
    const hasFilter = mockIdFilter.trim().length > 0;

    return (
      <section className="config-layout">
        <aside className="panel mock-list">
          <div className="panel-header">
            <span>
              {hasFilter
                ? `${filteredMockIds.length} of ${mappingsView.mockIds.length} mapping folders`
                : `${mappingsView.mockIds.length} mapping folders`}
            </span>
            <span className="panel-header-actions">
              {mappingsStatusError ? <span className="panel-status">Listing issue</span> : null}
              <button
                className="panel-refresh-button"
                onClick={() => void loadMappings(false)}
                disabled={loadingMappings || loadingMappingsTree || refreshing}
                aria-label={refreshing ? "Refreshing mappings" : "Refresh mappings"}
              >
                {loadingMappings || loadingMappingsTree || refreshing ? (
                  <span className="refresh-spinner" aria-hidden="true"></span>
                ) : (
                  <img src={refreshIcon} alt="" aria-hidden="true" className="refresh-icon" />
                )}
              </button>
            </span>
          </div>
          <div className="filter-row">
            <input
              value={mockIdFilter}
              onChange={(event) => setMockIdFilter(event.target.value)}
              placeholder="Filter mapping folders"
              aria-label="Filter mapping folders"
            />
          </div>
          {mappingsStatusError ? <p className="notice warning">{mappingsStatusError}</p> : null}
          {loadingMappings ? <p className="state">Loading mappings...</p> : null}
          {!loadingMappings && mappingsView.mockIds.length === 0 ? <p className="state">No mapping folders.</p> : null}
          {!loadingMappings && mappingsView.mockIds.length > 0 && filteredMockIds.length === 0 ? (
            <p className="state inline-state">No mapping folders match the filter.</p>
          ) : null}
          <div className="mock-buttons">
            {filteredMockIds.map((mockId) => (
              <button
                key={mockId}
                className={selectedMappingsMockId === mockId ? "mock-button active" : "mock-button"}
                onClick={() => selectMappingsMock(mockId)}
              >
                <span className="mock-button-text">
                  <span className="mono">{mockId}</span>
                  <span className="mock-base-url">{mockBaseUrl(mockId, mappingsView.routing)}</span>
                </span>
              </button>
            ))}
          </div>
        </aside>

        <section className="panel editor-panel">
          <div className="panel-header">
            {selectedMappingsMockId ? (
              <span className="mock-heading">
                <span className="mono">{selectedMappingsMockId}</span>
                <a href={mockBaseUrl(selectedMappingsMockId, mappingsView.routing)} target="_blank" rel="noreferrer">
                  {mockBaseUrl(selectedMappingsMockId, mappingsView.routing)}
                </a>
              </span>
            ) : (
              <span>Mapping files</span>
            )}
            {selectedMappingsMockId ? (
              <button
                className="danger-text-button small-button"
                onClick={requestDeleteMappingFolder}
                disabled={busyMappingFolder === selectedMappingsMockId}
              >
                {busyMappingFolder === selectedMappingsMockId ? "Deleting..." : "Delete folder"}
              </button>
            ) : null}
          </div>
          {loadingMappingsTree ? <p className="state">Loading file tree...</p> : null}
          {!loadingMappingsTree && selectedMappingsMockId && mappingsTree ? (
            <>
              {mappingsTree.children.length > 0 ? (
                <div className="file-tree-toolbar">
                  <button className="secondary-button small-button" type="button" onClick={expandAllMappingFolders}>
                    Expand all
                  </button>
                  <button className="secondary-button small-button" type="button" onClick={collapseAllMappingFolders}>
                    Collapse all
                  </button>
                </div>
              ) : null}
              {mappingsTree.children.length > 0 ? (
                <div className="file-tree">
                  {mappingsTree.children.map((child) => renderFileNode(child, 0))}
                </div>
              ) : renderMappingsEmptyState("No mapping files",
                "This mock’s folder is empty. Persist mappings in WireMock, then refresh.")}
            </>
          ) : null}
          {!loadingMappingsTree && !selectedMappingsMockId ? (
            renderMappingsEmptyState("Select a mock", "Choose a folder from the list to view its mapping files.")
          ) : null}
        </section>
      </section>
    );
  }

  function renderFileNode(node: MappingFileNode, depth: number) {
    const nodeKey = node.path || node.name;
    const collapsed = node.directory && collapsedMappingPaths.has(nodeKey);
    const hasChildren = node.children.length > 0;
    const rowClassName = node.directory ? "file-row folder-row" : "file-row";

    return (
      <div key={nodeKey} className="file-node">
        <div
          className={rowClassName}
          style={{ paddingLeft: `${depth * 18 + 12}px` }}
          role={node.directory ? "button" : undefined}
          tabIndex={node.directory ? 0 : undefined}
          aria-expanded={node.directory ? !collapsed : undefined}
          onClick={node.directory ? () => toggleMappingFolder(nodeKey) : undefined}
          onKeyDown={node.directory ? (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggleMappingFolder(nodeKey);
            }
          } : undefined}
        >
          <span className={node.directory ? "file-icon folder" : "file-icon file"} aria-hidden="true">
            {node.directory ? (collapsed ? ">" : "v") : "-"}
          </span>
          <span className="mono file-name">{node.name}</span>
          {node.directory ? (
            <span className="file-count">{folderItemLabel(node.children.length)}</span>
          ) : null}
          {!node.directory ? (
            <span className="file-actions">
              <button className="secondary-button small-button" onClick={() => openMappingFile(node)}>Open</button>
              <button
                className="danger-text-button small-button"
                onClick={() => requestDeleteMappingFile(node)}
                disabled={busyMappingPath === node.path}
              >
                {busyMappingPath === node.path ? "Deleting..." : "Delete"}
              </button>
            </span>
          ) : null}
        </div>
        {node.directory && hasChildren && !collapsed ? (
          <div>{node.children.map((child) => renderFileNode(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  }

  function renderOptionControl(option: OptionDefinition) {
    if (option.kind === "flag") {
      const inheritedFromBaseline = selectedMock ? hasOption(selectedMock.baseline.options, option.name) : false;
      return (
        <div className="option-row" key={option.name}>
          <label
            className="check-row"
            title={inheritedFromBaseline ? "Inherited from default config." : undefined}
          >
            <input
              type="checkbox"
              checked={Boolean(draft.flags[option.name])}
              disabled={inheritedFromBaseline}
              aria-label={inheritedFromBaseline
                ? `${option.label} is inherited from default config`
                : option.label}
              onChange={(event) => {
                setConfigDirty(true);
                setDraft((current) => ({
                  ...current,
                  flags: { ...current.flags, [option.name]: event.target.checked }
                }));
              }}
            />
            <OptionText option={option} />
          </label>
        </div>
      );
    }

    return (
      <div className="option-row" key={option.name}>
        <label className="field-row">
          <OptionText option={option} />
          {option.kind === "select" ? (
            <select
              value={draft.values[option.name] ?? ""}
              onChange={(event) => setDraftValue(option.name, event.target.value)}
            >
              <option value=""></option>
              {option.values.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          ) : option.kind.startsWith("optional_") ? (
            <span className="optional-option-control">
              <label className="optional-option-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(draft.flags[option.name])}
                  disabled={Boolean(draft.values[option.name]?.trim())}
                  onChange={(event) => {
                    setConfigDirty(true);
                    setDraft((current) => ({
                      ...current,
                      flags: { ...current.flags, [option.name]: event.target.checked }
                    }));
                  }}
                />
                No value
              </label>
              <input
                type={option.kind === "optional_number" ? "number" : "text"}
                {...numberInputAttributes(option)}
                value={draft.values[option.name] ?? ""}
                onChange={(event) => setDraftValue(option.name, event.target.value)}
              />
            </span>
          ) : (
            <input
              type={option.kind === "number" ? "number" : "text"}
              {...numberInputAttributes(option)}
              value={draft.values[option.name] ?? ""}
              onChange={(event) => setDraftValue(option.name, event.target.value)}
            />
          )}
        </label>
      </div>
    );
  }

  function setDraftValue(name: string, value: string) {
    setConfigDirty(true);
    setDraft((current) => ({ ...current, values: { ...current.values, [name]: value } }));
  }

  function setDraftField(area: "requests" | "limits", key: string, value: string) {
    setConfigDirty(true);
    setDraft((current) => ({ ...current, [area]: { ...current[area], [key]: value } }));
  }

  function renderConfirmDialog() {
    if (!confirmDialog) {
      return null;
    }

    return (
      <div className="dialog-backdrop" role="presentation">
        <div
          className="confirm-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
        >
          <h2 id="confirm-dialog-title">{confirmDialog.title}</h2>
          <p>{confirmDialog.body}</p>
          <div className="dialog-actions">
            <button
              className="secondary-button"
              onClick={() => setConfirmDialog(null)}
              disabled={confirming}
            >
              Cancel
            </button>
            {confirmDialog.secondaryLabel && confirmDialog.onSecondary ? (
              <button
                className="secondary-button"
                onClick={() => void confirmSecondaryAction()}
                disabled={confirming}
              >
                {confirming ? "Working..." : confirmDialog.secondaryLabel}
              </button>
            ) : null}
            <button
              className={confirmDialog.danger ? "danger-text-button" : "primary-button"}
              onClick={() => void confirmAction()}
              disabled={confirming}
            >
              {confirming ? "Working..." : confirmDialog.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function OptionText({ option }: { option: OptionDefinition }) {
  return (
    <span className="option-text">
      <span className="option-title">
        <span>{option.label}</span>
        <span className="option-name">{option.name}</span>
      </span>
      <span className="option-description">{option.description}</span>
    </span>
  );
}

function ConfigSummary({ title, data }: { title: string; data: ConfigData }) {
  return (
    <div className="summary">
      <h2>{title}</h2>
      <p className="mono compact">{data.options.length > 0 ? data.options.join(" ") : "No args"}</p>
      <p className="mono compact">{resourceSummary(data.resources)}</p>
    </div>
  );
}

function withLocalMock(configView: ConfigView, mockId: string): ConfigView {
  if (configView.mockIds.includes(mockId)) {
    return configView;
  }
  return {
    ...configView,
    mockIds: [...configView.mockIds, mockId].sort(),
    mocks: [
      ...configView.mocks,
      emptyMockConfigView(mockId, configView.defaultVersion)
    ].sort((left, right) => left.mockId.localeCompare(right.mockId))
  };
}

function emptyMockConfigView(mockId: string, defaultVersion: string): MockConfigView {
  return {
    mockId,
    lifecycle: "STOPPED",
    baseline: emptyConfig(),
    user: emptyUserConfig(),
    effective: { ...emptyConfig(), version: defaultVersion },
    wireMockVersion: defaultVersion,
    runtimeVersion: null
  };
}

function normalizeConfigView(configView: ConfigView & { routing?: RoutingView }): ConfigView {
  return {
    ...configView,
    routing: configView.routing ?? defaultRoutingView()
  };
}

function normalizeMappingsView(mappingsView: MappingsView & { routing?: RoutingView }): MappingsView {
  return {
    ...mappingsView,
    routing: mappingsView.routing ?? defaultRoutingView()
  };
}

function defaultRoutingView(): RoutingView {
  return { mode: "HOST", host: window.location.hostname };
}

function mockBaseUrl(mockId: string, routing: RoutingView) {
  const origin = window.location.origin;
  if (routing.mode === "PATH") {
    return `${origin}/${encodeURIComponent(mockId)}`;
  }

  const protocol = window.location.protocol;
  const host = hostWithBrowserPort(routing.host);
  return `${protocol}//${mockId}.${host}`;
}

function hostWithBrowserPort(configuredHost: string) {
  const host = configuredHost.trim() || window.location.hostname;
  if (host.includes(":") || !window.location.port) {
    return host;
  }
  return `${host}:${window.location.port}`;
}

function optionGroupNames(options: OptionDefinition[]) {
  return [
    ...groupOptions(options).map(([group]) => group),
    RESOURCE_GROUP_NAME,
    ADVANCED_ARGS_GROUP_NAME,
    SUMMARY_GROUP_NAME
  ];
}

function readStoredSet(key: string) {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === null) {
      return null;
    }
    const values = JSON.parse(stored);
    if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) {
      return null;
    }
    return new Set<string>(values);
  } catch {
    return null;
  }
}

function hasStoredSet(key: string) {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function writeStoredSet(key: string, values: Set<string>) {
  try {
    window.localStorage.setItem(key, JSON.stringify(Array.from(values).sort()));
  } catch {
    // Ignore storage failures; collapse state is a convenience only.
  }
}

function tabFromHash(): Tab {
  if (window.location.hash === "#config") {
    return "config";
  }
  if (window.location.hash === "#mappings") {
    return "mappings";
  }
  return "mocks";
}

function matchesMockFilter(value: string, filter: string) {
  const normalizedFilter = filter.trim().toLowerCase();
  return normalizedFilter.length === 0 || value.toLowerCase().includes(normalizedFilter);
}

function tabHash(tab: Tab) {
  if (tab === "config") {
    return "#config";
  }
  if (tab === "mappings") {
    return "#mappings";
  }
  return "#active";
}

function tabTitle(tab: Tab) {
  if (tab === "config") {
    return "Configuration";
  }
  if (tab === "mappings") {
    return "Persisted Mappings";
  }
  return "Active Mocks";
}

function tabSubtitle(tab: Tab, mappingsEnabled: boolean) {
  if (tab === "config") {
    return "Edit per-mock startup options.";
  }
  if (tab === "mappings") {
    return mappingsEnabled
      ? "Inspect persisted mock mapping files."
      : "Enable persistent mappings storage to inspect stored WireMock mapping files.";
  }
  return "Inspect currently active mocks.";
}

function mappingsTabTitle(loaded: boolean, enabled: boolean, error: string | null) {
  if (error) {
    return "Mappings status could not be loaded";
  }
  if (!loaded) {
    return "Checking persistent mappings storage";
  }
  return enabled ? undefined : "Enable persistent mappings storage to use this view";
}

function mappingFileUrl(mockId: string, path: string) {
  const params = new URLSearchParams({ path });
  return `${MAPPINGS_API_PATH}/${encodeURIComponent(mockId)}/files?${params.toString()}`;
}

function mappingFolderUrl(mockId: string) {
  return `${MAPPINGS_API_PATH}/${encodeURIComponent(mockId)}`;
}

function collectDirectoryPaths(node: MappingFileNode) {
  const paths = new Set<string>();

  function visit(current: MappingFileNode) {
    if (current.directory && current.path) {
      paths.add(current.path);
    }
    current.children.forEach(visit);
  }

  node.children.forEach(visit);
  return paths;
}

function folderItemLabel(count: number) {
  if (count === 0) {
    return "empty";
  }
  return `${count} ${count === 1 ? "item" : "items"}`;
}

function configMutationToast(action: string, mockId: string, lifecycle: MockConfigView["lifecycle"]) {
  const suffix = lifecycle === "STARTING" ? " Pod restart is starting."
    : lifecycle === "RUNNING" ? " Pod is running."
    : lifecycle === "FAILED" ? " Pod restart failed."
    : "";
  return `${action} for '${mockId}'.${suffix}`;
}
