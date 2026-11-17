import { forwardRef, type ButtonHTMLAttributes, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { cn, cv, Panel } from '@lumacast/ui';

type PanelMenuLevelProps = {
    child?: boolean;
};

// Cast's panel vocabulary composed from @lumacast/ui Panel. Root and Content are
// the ui surface; Group/GroupTitle/GroupFooter/MenuItem are cast-specific
// sidebar parts the ui Panel has no equivalent for.
function PanelRoot({ children, className, ...rest }: ComponentPropsWithoutRef<'section'>) {
    return (
        <Panel {...rest} fill={false} className={cn('border-r border-secondary', className)}>
            {children}
        </Panel>
    );
}

function PanelContent({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    return (
        <Panel.Body {...rest} className={cn('inline-flex w-full flex-col items-start justify-start scrollbar-hidden', className)}>
            {children}
        </Panel.Body>
    );
}

function PanelGroup({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    return (
        <div {...rest} className={cn('w-full inline-flex flex-col justify-start items-start', className)}>{children}</div>
    );
}


function PanelGroupTitle({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    return (
        <div {...rest} className={cn('w-full h-9 px-2 inline-flex justify-start items-center gap-2.5 border-b border-secondary', className)}>
            {children}
        </div>
    );
}

function PanelGroupFooter({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    return (
        <div {...rest} className={cn('w-full h-6 px-2 inline-flex justify-start items-center gap-2.5 border-t border-secondary', className)}>
            {children}
        </div>
    );
}

function PanelGroupContent({ children, className, ...rest }: ComponentPropsWithoutRef<'div'>) {
    return (
        <div {...rest} className={cn('w-full flex flex-col justify-start items-start', className)}>{children}</div>
    );
}

type PanelMenuItemProps = PanelMenuLevelProps & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
    active?: boolean;
    children?: ReactNode;
};

const menuItemVariants = cv({
    base: ['w-full min-h-7 py-1 px-2 inline-flex justify-start items-center gap-2 overflow-hidden'],
    variants: {
        state: {
            active: ['bg-brand-subtle text-brand hover:bg-brand-soft active:bg-brand-soft-hover'],
            inactive: ['bg-transparent text-secondary hover:bg-tertiary active:bg-secondary'],
        },
    },
    defaultVariants: {
        state: 'inactive',
    },
});

const PanelMenuItem = forwardRef<HTMLButtonElement, PanelMenuItemProps>(function PanelMenuItem(
    { children, active = false, className, onClick, ...buttonProps },
    ref,
) {
    const itemState = active ? 'active' : 'inactive';
    const cursorClassName = onClick ? 'cursor-pointer' : 'cursor-default';

    return (
        <div className="w-full">
            <button
                ref={ref}
                type="button"
                className={cn(menuItemVariants({ state: itemState }), cursorClassName, className)}
                onClick={onClick}
                {...buttonProps}
            >
                {children}
            </button>
        </div>
    );
});

export const LumaCastPanel = {
    Root: PanelRoot,
    Content: PanelContent,
    Group: PanelGroup,
    GroupTitle: PanelGroupTitle,
    GroupFooter: PanelGroupFooter,
    GroupContent: PanelGroupContent,
    MenuItem: PanelMenuItem,
};
