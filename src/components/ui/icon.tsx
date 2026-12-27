import { Image, token, type ImageAsset } from "nsh";
import alertCircleIcon from "../../../assets/icons/alert-circle.svg";
import arrowDownIcon from "../../../assets/icons/arrow-down.svg";
import arrowUpIcon from "../../../assets/icons/arrow-up.svg";
import checkCircleIcon from "../../../assets/icons/check-circle.svg";
import checkIcon from "../../../assets/icons/check.svg";
import chevronDownIcon from "../../../assets/icons/chevron-down.svg";
import chevronRightIcon from "../../../assets/icons/chevron-right.svg";
import chevronUpIcon from "../../../assets/icons/chevron-up.svg";
import clearIcon from "../../../assets/icons/clear.svg";
import collapseTextInputIcon from "../../../assets/icons/icon-park-outline--collapse-text-input.svg";
import closeCircleIcon from "../../../assets/icons/close-circle.svg";
import closeIcon from "../../../assets/icons/close.svg";
import copyIcon from "../../../assets/icons/copy.svg";
import cubeOutlineIcon from "../../../assets/icons/cube-outline.svg";
import deeplIcon from "../../../assets/icons/deepl.svg";
import deleteIcon from "../../../assets/icons/delete.svg";
import editIcon from "../../../assets/icons/edit.svg";
import englishIcon from "../../../assets/icons/icon-park-outline--english.svg";
import filePdfIcon from "../../../assets/icons/file-pdf.svg";
import fileTextIcon from "../../../assets/icons/file-text.svg";
import gripVerticalIcon from "../../../assets/icons/grip-vertical.svg";
import infoIcon from "../../../assets/icons/icon-park-outline--info.svg";
import lightningSolidIcon from "../../../assets/icons/lightning-solid.svg";
import lightningIcon from "../../../assets/icons/lightning.svg";
import markdownOutlineIcon from "../../../assets/icons/markdown-outline.svg";
import markdownSolidIcon from "../../../assets/icons/markdown-solid.svg";
import mdiAlertIcon from "../../../assets/icons/mdi--alert.svg";
import mdiAlertCircleIcon from "../../../assets/icons/mdi--alert-circle.svg";
import mdiArrowCollapseIcon from "../../../assets/icons/mdi--arrow-collapse.svg";
import mdiArrowLeftIcon from "../../../assets/icons/mdi--arrow-left.svg";
import mdiArrowRightIcon from "../../../assets/icons/mdi--arrow-right.svg";
import mdiArrowRightBottomIcon from "../../../assets/icons/mdi--arrow-right-bottom.svg";
import mdiArrowTopLeftIcon from "../../../assets/icons/mdi--arrow-top-left.svg";
import mdiArrowULeftTopIcon from "../../../assets/icons/mdi--arrow-u-left-top.svg";
import mdiBookmarkOutlineIcon from "../../../assets/icons/mdi--bookmark-outline.svg";
import mdiBookOpenVariantOutlineIcon from "../../../assets/icons/mdi--book-open-variant-outline.svg";
import mdiCheckIcon from "../../../assets/icons/mdi--check.svg";
import mdiChevronDownIcon from "../../../assets/icons/mdi--chevron-down.svg";
import mdiChevronRightIcon from "../../../assets/icons/mdi--chevron-right.svg";
import mdiChevronUpIcon from "../../../assets/icons/mdi--chevron-up.svg";
import mdiCloudSyncOutlineIcon from "../../../assets/icons/mdi--cloud-sync-outline.svg";
import mdiCloseCircleIcon from "../../../assets/icons/mdi--close-circle.svg";
import mdiCloseIcon from "../../../assets/icons/mdi--close.svg";
import mdiCompareIcon from "../../../assets/icons/mdi--compare.svg";
import mdiContentCopyIcon from "../../../assets/icons/mdi--content-copy.svg";
import mdiContentPasteIcon from "../../../assets/icons/mdi--content-paste.svg";
import mdiCreationIcon from "../../../assets/icons/mdi--creation.svg";
import mdiCubeOutlineIcon from "../../../assets/icons/mdi--cube-outline.svg";
import mdiDeleteOutlineIcon from "../../../assets/icons/mdi--delete-outline.svg";
import mdiDotsHorizontalIcon from "../../../assets/icons/mdi--dots-horizontal.svg";
import mdiDownloadOutlineIcon from "../../../assets/icons/mdi--download-outline.svg";
import mdiEyeOffOutlineIcon from "../../../assets/icons/mdi--eye-off-outline.svg";
import mdiEyeOutlineIcon from "../../../assets/icons/mdi--eye-outline.svg";
import mdiFileDocumentOutlineIcon from "../../../assets/icons/mdi--file-document-outline.svg";
import mdiFileOutlineIcon from "../../../assets/icons/mdi--file-outline.svg";
import mdiFileUploadOutlineIcon from "../../../assets/icons/mdi--file-upload-outline.svg";
import mdiFlashIcon from "../../../assets/icons/mdi--flash.svg";
import mdiFlashOutlineIcon from "../../../assets/icons/mdi--flash-outline.svg";
import mdiFolderOutlineIcon from "../../../assets/icons/mdi--folder-outline.svg";
import mdiFormatListBulletedIcon from "../../../assets/icons/mdi--format-list-bulleted.svg";
import mdiFormatQuoteCloseIcon from "../../../assets/icons/mdi--format-quote-close.svg";
import mdiHistoryIcon from "../../../assets/icons/mdi--history.svg";
import mdiImageOutlineIcon from "../../../assets/icons/mdi--image-outline.svg";
import mdiImagePlusIcon from "../../../assets/icons/mdi--image-plus.svg";
import mdiInformationIcon from "../../../assets/icons/mdi--information.svg";
import mdiKeyOutlineIcon from "../../../assets/icons/mdi--key-outline.svg";
import mdiLanguageMarkdownIcon from "../../../assets/icons/mdi--language-markdown.svg";
import mdiLanguageMarkdownOutlineIcon from "../../../assets/icons/mdi--language-markdown-outline.svg";
import mdiLightningBoltOutlineIcon from "../../../assets/icons/mdi--lightning-bolt-outline.svg";
import mdiLinkVariantIcon from "../../../assets/icons/mdi--link-variant.svg";
import mdiLinkVariantOffIcon from "../../../assets/icons/mdi--link-variant-off.svg";
import mdiListBoxOutlineIcon from "../../../assets/icons/mdi--list-box-outline.svg";
import mdiLockOpenOutlineIcon from "../../../assets/icons/mdi--lock-open-outline.svg";
import mdiLockOutlineIcon from "../../../assets/icons/mdi--lock-outline.svg";
import mdiNumeric1BoxOutlineIcon from "../../../assets/icons/mdi--numeric-1-box-outline.svg";
import mdiNumeric2BoxOutlineIcon from "../../../assets/icons/mdi--numeric-2-box-outline.svg";
import mdiNumeric3BoxOutlineIcon from "../../../assets/icons/mdi--numeric-3-box-outline.svg";
import mdiOcrIcon from "../../../assets/icons/mdi--ocr.svg";
import mdiOpenInNewIcon from "../../../assets/icons/mdi--open-in-new.svg";
import mdiPauseIcon from "../../../assets/icons/mdi--pause.svg";
import mdiPencilIcon from "../../../assets/icons/mdi--pencil.svg";
import mdiPinOutlineIcon from "../../../assets/icons/mdi--pin-outline.svg";
import mdiPinIcon from "../../../assets/icons/mdi--pin.svg";
import mdiPlayIcon from "../../../assets/icons/mdi--play.svg";
import mdiPlusIcon from "../../../assets/icons/mdi--plus.svg";
import mdiRefreshIcon from "../../../assets/icons/mdi--refresh.svg";
import mdiShareVariantOutlineIcon from "../../../assets/icons/mdi--share-variant-outline.svg";
import mdiShieldCheckOutlineIcon from "../../../assets/icons/mdi--shield-check-outline.svg";
import mdiShieldLockOutlineIcon from "../../../assets/icons/mdi--shield-lock-outline.svg";
import mdiStopCircleOutlineIcon from "../../../assets/icons/mdi--stop-circle-outline.svg";
import mdiStopIcon from "../../../assets/icons/mdi--stop.svg";
import mdiSwapHorizontalIcon from "../../../assets/icons/mdi--swap-horizontal.svg";
import mdiTextRecognitionIcon from "../../../assets/icons/mdi--text-recognition.svg";
import mdiTranslateIcon from "../../../assets/icons/mdi--translate.svg";
import mdiTtsIcon from "../../../assets/icons/mdi--tts.svg";
import mdiTuneVariantIcon from "../../../assets/icons/mdi--tune-variant.svg";
import mdiVolumeHighIcon from "../../../assets/icons/mdi--volume-high.svg";
import minusIcon from "../../../assets/icons/minus.svg";
import pauseIcon from "../../../assets/icons/icon-park-outline--pause.svg";
import picIcon from "../../../assets/icons/pic.svg";
import pinSolidIcon from "../../../assets/icons/pin-solid.svg";
import pinIcon from "../../../assets/icons/pin.svg";
import plusIcon from "../../../assets/icons/plus.svg";
import refreshIcon from "../../../assets/icons/refresh.svg";
import scanningIcon from "../../../assets/icons/icon-park-outline--scanning.svg";
import searchIcon from "../../../assets/icons/search.svg";
import speakerOneIcon from "../../../assets/icons/icon-park-outline--volume-notice.svg";
import switchIcon from "../../../assets/icons/switch.svg";
import videoIcon from "../../../assets/icons/video.svg";

const ICONS = {
  "alert-circle": alertCircleIcon,
  "arrow-down": arrowDownIcon,
  "arrow-up": arrowUpIcon,
  check: checkIcon,
  "check-circle": checkCircleIcon,
  "chevron-down": chevronDownIcon,
  "chevron-right": chevronRightIcon,
  "chevron-up": chevronUpIcon,
  clear: clearIcon,
  close: closeIcon,
  "close-circle": closeCircleIcon,
  "collapse-text-input": collapseTextInputIcon,
  copy: copyIcon,
  "cube-outline": cubeOutlineIcon,
  deepl: deeplIcon,
  delete: deleteIcon,
  edit: editIcon,
  english: englishIcon,
  "file-pdf": filePdfIcon,
  "file-text": fileTextIcon,
  "grip-vertical": gripVerticalIcon,
  info: infoIcon,
  lightning: lightningIcon,
  "lightning-solid": lightningSolidIcon,
  "markdown-outline": markdownOutlineIcon,
  "markdown-solid": markdownSolidIcon,
  "mdi:alert": mdiAlertIcon,
  "mdi:alert-circle": mdiAlertCircleIcon,
  "mdi:arrow-collapse": mdiArrowCollapseIcon,
  "mdi:arrow-left": mdiArrowLeftIcon,
  "mdi:arrow-right": mdiArrowRightIcon,
  "mdi:arrow-right-bottom": mdiArrowRightBottomIcon,
  "mdi:arrow-top-left": mdiArrowTopLeftIcon,
  "mdi:arrow-u-left-top": mdiArrowULeftTopIcon,
  "mdi:bookmark-outline": mdiBookmarkOutlineIcon,
  "mdi:book-open-variant-outline": mdiBookOpenVariantOutlineIcon,
  "mdi:check": mdiCheckIcon,
  "mdi:chevron-down": mdiChevronDownIcon,
  "mdi:chevron-right": mdiChevronRightIcon,
  "mdi:chevron-up": mdiChevronUpIcon,
  "mdi:cloud-sync-outline": mdiCloudSyncOutlineIcon,
  "mdi:close": mdiCloseIcon,
  "mdi:close-circle": mdiCloseCircleIcon,
  "mdi:compare": mdiCompareIcon,
  "mdi:content-copy": mdiContentCopyIcon,
  "mdi:content-paste": mdiContentPasteIcon,
  "mdi:creation": mdiCreationIcon,
  "mdi:cube-outline": mdiCubeOutlineIcon,
  "mdi:delete-outline": mdiDeleteOutlineIcon,
  "mdi:dots-horizontal": mdiDotsHorizontalIcon,
  "mdi:download-outline": mdiDownloadOutlineIcon,
  "mdi:eye-off-outline": mdiEyeOffOutlineIcon,
  "mdi:eye-outline": mdiEyeOutlineIcon,
  "mdi:file-document-outline": mdiFileDocumentOutlineIcon,
  "mdi:file-outline": mdiFileOutlineIcon,
  "mdi:file-upload-outline": mdiFileUploadOutlineIcon,
  "mdi:flash": mdiFlashIcon,
  "mdi:flash-outline": mdiFlashOutlineIcon,
  "mdi:folder-outline": mdiFolderOutlineIcon,
  "mdi:format-list-bulleted": mdiFormatListBulletedIcon,
  "mdi:format-quote-close": mdiFormatQuoteCloseIcon,
  "mdi:history": mdiHistoryIcon,
  "mdi:image-outline": mdiImageOutlineIcon,
  "mdi:image-plus": mdiImagePlusIcon,
  "mdi:information": mdiInformationIcon,
  "mdi:key-outline": mdiKeyOutlineIcon,
  "mdi:language-markdown": mdiLanguageMarkdownIcon,
  "mdi:language-markdown-outline": mdiLanguageMarkdownOutlineIcon,
  "mdi:lightning-bolt-outline": mdiLightningBoltOutlineIcon,
  "mdi:link-variant": mdiLinkVariantIcon,
  "mdi:link-variant-off": mdiLinkVariantOffIcon,
  "mdi:list-box-outline": mdiListBoxOutlineIcon,
  "mdi:lock-open-outline": mdiLockOpenOutlineIcon,
  "mdi:lock-outline": mdiLockOutlineIcon,
  "mdi:numeric-1-box-outline": mdiNumeric1BoxOutlineIcon,
  "mdi:numeric-2-box-outline": mdiNumeric2BoxOutlineIcon,
  "mdi:numeric-3-box-outline": mdiNumeric3BoxOutlineIcon,
  "mdi:ocr": mdiOcrIcon,
  "mdi:open-in-new": mdiOpenInNewIcon,
  "mdi:pause": mdiPauseIcon,
  "mdi:pencil": mdiPencilIcon,
  "mdi:pin": mdiPinIcon,
  "mdi:pin-outline": mdiPinOutlineIcon,
  "mdi:play": mdiPlayIcon,
  "mdi:plus": mdiPlusIcon,
  "mdi:refresh": mdiRefreshIcon,
  "mdi:share-variant-outline": mdiShareVariantOutlineIcon,
  "mdi:shield-check-outline": mdiShieldCheckOutlineIcon,
  "mdi:shield-lock-outline": mdiShieldLockOutlineIcon,
  "mdi:stop": mdiStopIcon,
  "mdi:stop-circle-outline": mdiStopCircleOutlineIcon,
  "mdi:swap-horizontal": mdiSwapHorizontalIcon,
  "mdi:text-recognition": mdiTextRecognitionIcon,
  "mdi:translate": mdiTranslateIcon,
  "mdi:tts": mdiTtsIcon,
  "mdi:tune-variant": mdiTuneVariantIcon,
  "mdi:volume-high": mdiVolumeHighIcon,
  minus: minusIcon,
  pause: pauseIcon,
  pic: picIcon,
  pin: pinIcon,
  "pin-solid": pinSolidIcon,
  plus: plusIcon,
  refresh: refreshIcon,
  scanning: scanningIcon,
  search: searchIcon,
  "speaker-one": speakerOneIcon,
  switch: switchIcon,
  video: videoIcon,
} satisfies Record<string, ImageAsset>;

/** Supported monochrome icon names sourced from assets/icons. */
export type IconName = keyof typeof ICONS;

/** Theme token names usable as an icon tint color. */
export type IconTone =
  | "foreground"
  | "muted-foreground"
  | "primary-foreground"
  | "secondary-foreground"
  | "accent-foreground"
  | "brand"
  | "info"
  | "info-foreground"
  | "info-ink"
  | "destructive"
  | "destructive-foreground"
  | "destructive-ink"
  | "success"
  | "success-foreground"
  | "success-ink"
  | "warning"
  | "warning-foreground"
  | "warning-ink";

interface IconProps {
  name: IconName;
  tone?: IconTone;
  class?: string;
  accessibilityLabel?: string;
}

/** Monochrome theme-tinted SVG icon. */
export function Icon(props: IconProps) {
  return (
    <Image
      src={ICONS[props.name]}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityElementsHidden={!props.accessibilityLabel}
      // Clip intrinsic SVG bounds (48x48 viewBox) so Taffy does not leak phantom overflow into ancestor Scroll views.
      class={`overflow-hidden ${props.class ?? "size-4"}`}
      // Runtime theme token tint keeps monochrome outline icons legible in light and dark modes.
      style={{ tintColor: token(props.tone ?? "foreground") }}
    />
  );
}
