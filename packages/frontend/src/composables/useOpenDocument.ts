import { ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  diagramKindFor,
  isHwp,
  isIwork,
  isOffice,
  toolKindFor,
  viewerKindFor,
} from '@/config/app';
import { fetchBlankTemplate, type BlankDocumentType } from '@/utils/appError';
import { officeOpenToken, stageOfficeBuffer, stageOfficeFile } from '@/composables/officeSession';
import {
  storeHwpBuffer,
  storeHwpFile,
} from '@/composables/useSessionLifecycle';
import { stageDiagramFile } from '@/composables/diagramSession';
import { stageImageEditFile } from '@/composables/imageEditSession';
import {
  recordRecentFile,
  resolveRecentFile,
  type RecentFileEntry,
} from '@/composables/useRecentFiles';
import { stageScannerFiles } from '@/composables/scannerSession';
import { iworkOpenToken, stageViewerFiles } from '@/composables/viewerSession';
import { createDesktopFileHandle } from '@/pwa/fileLaunch';
import { bindFileHandle, handleOf, readFromDisk } from '@/utils/fileAccess';

export function useOpenDocument() {
  const router = useRouter();
  const busy = ref(false);
  const error = ref('');

  async function openDocument(
    input: File | FileList | readonly File[] | undefined,
  ): Promise<boolean> {
    if (!input || busy.value) return false;
    const files =
      input instanceof File
        ? [input]
        : Array.from(input);
    const isDesktop = Boolean(window.sejongDesktop);
    const file =
      files.find((candidate) =>
        isDesktop
          ? isHwp(candidate.name) || isOffice(candidate.name) || isIwork(candidate.name)
          : viewerKindFor(candidate.name) ||
            toolKindFor(candidate.name) ||
            diagramKindFor(candidate.name) ||
            isHwp(candidate.name) ||
            isOffice(candidate.name),
      ) ?? files[0];
    if (!file) return false;
    if (!handleOf(file) && window.sejongDesktop?.getFilePath) {
      const desktopPath = window.sejongDesktop.getFilePath(file);
      if (desktopPath) {
        bindFileHandle(file, createDesktopFileHandle(window.sejongDesktop, desktopPath));
      }
    }
    error.value = '';
    busy.value = true;

    try {
      if (isIwork(file.name)) {
        const handle = handleOf(file);
        const resolvedFile =
          isDesktop && file.size === 0 && handle
            ? await readFromDisk(handle)
            : file;
        if (isDesktop) {
          recordRecentFile({
            name: resolvedFile.name,
            file: resolvedFile,
            handle: handleOf(resolvedFile) ?? handle,
          });
        }
        stageViewerFiles('iwork', [resolvedFile]);
        await router.push({ name: 'iwork-viewer', query: { d: String(iworkOpenToken()) } });
        return true;
      }

      if (!isDesktop) {
        const viewerKind = viewerKindFor(file.name);
        if (viewerKind) {
          stageViewerFiles(viewerKind, files);
          await router.push({ name: `${viewerKind}-viewer` });
          return true;
        }

        const toolKind = toolKindFor(file.name);
        if (toolKind === 'scanner') {
          const images = files.filter((candidate) => toolKindFor(candidate.name) === 'scanner');
          stageScannerFiles(images.length ? images : [file]);
          await router.push({ name: 'tools-scanner' });
          return true;
        }
        if (toolKind === 'imageedit') {
          stageImageEditFile(file);
          await router.push({ name: 'tools-image-edit' });
          return true;
        }

        const diagramKind = diagramKindFor(file.name);
        if (diagramKind) {
          stageDiagramFile(diagramKind, file);
          await router.push({ name: `${diagramKind}-editor` });
          return true;
        }
      }

      if (isHwp(file.name)) {
        if (isDesktop) {
          recordRecentFile({ name: file.name, file, handle: handleOf(file) });
        }
        await storeHwpFile(file);
        await router.push({ name: 'rhwp-editor' });
        return true;
      }

      if (!isOffice(file.name)) {
        error.value = isDesktop
          ? '데스크톱 앱은 오피스(Word·Excel·PPT·PDF·CSV), 한글(HWP·HWPX), Apple iWork(Pages·Numbers·Keynote) 문서를 지원합니다. 다이어그램·CAD·3D·스캐너 등은 온라인(office.sejong.dev)에서 이용해 주세요.'
          : '지원하지 않는 형식입니다. 오피스, HWP, iWork(Pages·Numbers·Keynote), 다이어그램, CAD/3D 또는 이미지를 선택해 주세요.';
        return false;
      }

      if (isDesktop) {
        recordRecentFile({ name: file.name, file, handle: handleOf(file) });
      }
      await stageOfficeFile(file);
      await router.push({ name: 'office-editor', query: { d: String(officeOpenToken()) } });
      return true;
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : '파일을 열 수 없습니다.';
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function createAndOpenBlank(type: BlankDocumentType): Promise<boolean> {
    if (busy.value) return false;
    error.value = '';
    busy.value = true;

    try {
      const buffer = await fetchBlankTemplate(type);
      const name = `새문서.${type}`;

      if (type === 'hwpx') {
        storeHwpBuffer(name, buffer);
        await router.push({ name: 'rhwp-editor' });
        return true;
      }

      stageOfficeBuffer(name, buffer);
      await router.push({ name: 'office-editor', query: { d: String(officeOpenToken()) } });
      return true;
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : '새 문서를 만들 수 없습니다.';
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function openRecentDocument(entry: RecentFileEntry): Promise<boolean> {
    if (busy.value) return false;
    error.value = '';
    try {
      const file = await resolveRecentFile(entry);
      return await openDocument(file);
    } catch (err) {
      error.value =
        err instanceof Error ? err.message : '최근 파일을 열 수 없습니다.';
      return false;
    }
  }

  return { busy, error, openDocument, openRecentDocument, createAndOpenBlank };
}
