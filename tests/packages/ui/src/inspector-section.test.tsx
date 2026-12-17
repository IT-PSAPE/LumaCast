import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InspectorSection } from '@lumacast/ui';

describe('InspectorSection', () => {
  it('is a plain titled group when it cannot be closed', () => {
    render(<InspectorSection><InspectorSection.Header>Position</InspectorSection.Header><InspectorSection.Body>Fields</InspectorSection.Body></InspectorSection>);
    expect(screen.getByRole('heading', { name: 'Position' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Fields')).toBeInTheDocument();
  });

  it('opens and closes from its title', () => {
    const onOpenChange = vi.fn();
    const section = (open: boolean) => <InspectorSection open={open} onOpenChange={onOpenChange}><InspectorSection.Header>Crop</InspectorSection.Header><InspectorSection.Body>Fields</InspectorSection.Body></InspectorSection>;
    const { rerender } = render(section(false));
    expect(screen.queryByText('Fields')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crop', expanded: false }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    rerender(section(true));
    expect(screen.getByText('Fields')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crop', expanded: true })).toBeInTheDocument();
  });
});
