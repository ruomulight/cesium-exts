import type { ActiveView, GalleryCategory } from "@/types/sandcastle";

import { Icon } from "@/components/icon";
import { ModeToggle } from "@/components/mode-toggle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";

const EDITOR_OPTIONS = [
  { category: "cesium", label: "Cesium", icon: "simple-icons:cesium" },
  { category: "openlayers", label: "OpenLayers", icon: "logos:openlayers" }
] as const;

interface SidebarProps {
  activeView: ActiveView;
  editorCategory: GalleryCategory;
  onOpenGallery: (category: GalleryCategory) => void;
  onOpenEditor: (category: GalleryCategory) => void;
}

export function AppSidebar({ activeView, editorCategory, onOpenGallery, onOpenEditor }: SidebarProps) {
  return (
    <div className="flex w-12 h-full flex-col justify-between py-4 border-r bg-background">
      <div className="flex flex-col items-center gap-4">
        {EDITOR_OPTIONS.map(({ category, label, icon }) => (
          <Button
            key={category}
            variant={activeView === category ? "secondary" : "ghost"}
            size="icon"
            title={`${label}示例`}
            onClick={() => onOpenGallery(category)}
          >
            <Icon icon={icon} className="text-xl" />
          </Button>
        ))}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            openOnHover
            closeDelay={150}
            aria-label="选择编辑器"
            render={<Button variant={activeView === "editor" ? "secondary" : "ghost"} size="icon" />}
          >
            <Icon icon="mdi:application-braces-outline" className="text-xl" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={8} className="w-max min-w-52">
            <DropdownMenuRadioGroup value={editorCategory} onValueChange={onOpenEditor}>
              {EDITOR_OPTIONS.map(({ category, label, icon }) => (
                <DropdownMenuRadioItem key={category} value={category} closeOnClick className="gap-2 py-2 pl-2">
                  <Icon icon={icon} className="size-4" />
                  <span>{label} 编辑器</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex flex-col items-center gap-4">
        <ModeToggle />
        <Button variant="ghost" size="icon" className="h-10 w-10" title="设置">
          <Icon icon="mdi:settings-outline" className="text-xl" />
        </Button>
      </div>
    </div>
  );
}
