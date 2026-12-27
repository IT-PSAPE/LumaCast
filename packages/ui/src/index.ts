// The single public entry point for @lumacast/ui. Everything exported here is
// domain-agnostic: these primitives know nothing about casts, slides, decks or
// NDI, which is what lets the Cloud and Flux surfaces reuse them unchanged.
// Feature-aware controls stay in the owning app.
//
// The shared stylesheet is a public export too, reached as the
// `@lumacast/ui/theme.css` subpath (mapped in package.json "exports"); it is
// deliberately not re-exported from here because CSS must be imported by the
// bundler, not by module evaluation.
export { clsx, type ClassDictionary, type ClassValue } from './clsx';
export { cn } from './cn';
export { cv } from './cv';
// Stroke icons, which never draw in duotone, and the provider that draws every other icon that way.
export * from './icons';
export { Button, type ButtonVariant, type ButtonSize, type ButtonRootProps, type IconButtonProps } from './button';
export { SegmentedControl } from './segmented-control';
export { ToggleGroup, type ToggleGroupProps, type ToggleGroupItemProps } from './toggle-group';
export { TextBlock, Heading, Body, Label, type TextTone, type LabelWeight } from './text';
export { EmptyState } from './empty-state';
export { Modal, type ModalProps, type ModalSize, type ModalPlacement } from './modal';
export { Select, type SelectProps, type SelectOptionProps } from './select';
export { Checkbox, type CheckboxProps } from './checkbox';
export { Switch, type SwitchProps } from './switch';
export { Input, type InputProps } from './input';
export { InlineRenameInput, type InlineRenameInputProps } from './inline-rename-input';
export { RenameField, type RenameFieldHandle, type RenameFieldProps } from './rename-field';
export { ScrollArea, type ScrollAreaProps, type ScrollAreaOrientation } from './scroll-area';
export { Rating, type RatingProps } from './rating';
export { Tile, type TileProps, type TileMediaProps, type TilePartProps } from './tile';
export {
  OverlayStackContext,
  OverlayStackProvider,
  useOverlayStack,
  useOverlayContainer,
  useOverlayStackEntry,
  type OverlayStackValue,
} from './overlay';
export { ContextMenu, useContextMenu, useContextMenuTrigger, type ContextMenuPoint } from './context-menu';
export { OVERLAY_SURFACE_CLASSES } from './overlay';
export { Popover, type PopoverPlacement, type PopoverAnchor, type PopoverRootProps, type PopoverContentProps } from './popover';
export {
  MenuEntries,
  PointContextMenu,
  usePointContextMenu,
  type MenuItem,
  type MenuEntry,
  type MenubarMenu,
  type MenuEntriesProps,
  type PointContextMenuProps,
  type PointContextMenuTrigger,
  type UsePointContextMenuResult,
} from './menu-entries';
export { DropdownMenu, type DropdownMenuItemProps, type DropdownMenuSubmenuProps, type DropdownMenuRowProps, type DropdownMenuProps, type DropdownMenuRenderProps, type DropdownMenuContent } from './dropdown-menu';
export { Field, useFieldContext, type FieldProps, type FieldLabelPlacement, type FieldLabelProps, type FieldHintProps, type FieldErrorProps, type FieldContextValue } from './field';
export { TextField, type TextFieldProps } from './text-field';
export { Tag, type TagProps, type TagSize } from './tag';
export { TagInput, type TagInputProps } from './tag-input';
export { TagPicker, type TagPickerProps } from './tag-picker';
export { Textarea, type TextareaProps } from './textarea';
export { NumberField, type NumberFieldProps, type NumberFieldRawProps } from './number-field';
export { Slider, type SliderProps } from './slider';
export { useSliderInteraction, type SliderInteractionOptions } from './use-slider-interaction';
export { RangeSlider, type RangeSliderProps, type RangeValue } from './range-slider';
export { ColorField, normalizeHex, type ColorFieldProps } from './color-field';
export {
  Tabs,
  type TabsProps,
  type TabsListProps,
  type TabsTabProps,
  type TabsPanelProps,
} from './tabs';
export {
  Accordion,
  type AccordionProps,
  type AccordionItemProps,
  type AccordionHeaderProps,
  type AccordionActionsProps,
  type AccordionPanelProps,
  type AccordionTriggerProps,
  type AccordionContentProps,
  type AccordionItemState,
  useAccordionItem,
} from './accordion';
export { Separator, type SeparatorProps } from './separator';
export { Badge, type BadgeProps } from './badge';
export { StatusDot, type StatusDotProps, type StatusTone } from './status-dot';
export { Tooltip, TooltipProvider, type TooltipProps, type TooltipProviderProps } from './tooltip';
export { Toaster, dismissToast, toast, useToast, type ToastAction, type ToastOptions, type ToastTone, type ToasterProps } from './toast';
export { Banner, type BannerProps, type BannerTone } from './banner';
export { Progress, type ProgressProps } from './progress';
export { AudioMeter, type AudioMeterProps, type MeterZone, type MeterTick } from './meter';
export { VolumeMeter, gainToDb, dbToGain, type VolumeMeterProps } from './volume-meter';
export { Spinner, type SpinnerProps } from './spinner';
export { ConfirmProvider, useConfirm, type ConfirmOptions } from './confirm-dialog';
export {
  Panel,
  type PanelProps,
  type PanelHeaderProps,
  type PanelHeaderContentProps,
  type PanelHeaderActionsProps,
  type PanelSubheaderProps,
  type PanelBodyProps,
  type PanelFooterProps,
} from './panel';
export { StatusBar, type StatusBarProps, type StatusBarItemProps } from './status-bar';
export { StatusFigures, type StatusFiguresProps } from './status-figures';
export { Toolbar, type ToolbarProps, type ToolbarGroupProps, type ToolbarButtonProps } from './toolbar';
export { Sidebar, type SidebarProps, type SidebarNavProps, type SidebarGroupProps, type SidebarFooterProps } from './sidebar';
export {
  Section,
  type SectionProps,
  type SectionHeaderProps,
  type SectionActionsProps,
  type SectionBodyProps,
  type SectionRowProps,
} from './section';
export { ListRow, type ListRowProps, type ListRowSurfaceProps, type ListRowPartProps } from './list-row';
export {
  Split,
  normalizeSplitLayout,
  collapseSplitPane,
  expandSplitPane,
  resizeSplitFromDelta,
  fitSplitLayoutToContainer,
  type SplitResizeResult,
  type SplitProps,
  type SplitPaneProps,
  type SplitPaneConfig,
  type SplitPaneLayout,
  type SplitLayout,
  type SplitChangeReason,
  type SplitChangeMeta,
} from './split';
export { InspectorSection, InspectorSections, type InspectorSectionRootProps, type InspectorSectionsProps } from './inspector-section';
export { InspectorHeading, type InspectorHeadingProps } from './inspector-heading';
export { InspectorField, FieldPrefix, FieldSuffix } from './inspector-field';
export { ResizeHandle, type ResizeHandleProps, type ResizeSource } from './resize-handle';
export { ApplicationMenuButton, type ApplicationMenuButtonProps } from './application-menu-button';
export {
  WindowChrome,
  detectWindowChromePlatform,
  type WindowChromeProps,
  type WindowChromePlatform,
} from './window-chrome';
