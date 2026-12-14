import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CategoryColorPicker } from '../CategoryColorPicker';

afterEach(() => cleanup());

describe('CategoryColorPicker', () => {
  it('picks automatic, a theme color or a custom color', () => {
    const onChange = vi.fn();
    render(<CategoryColorPicker value="theme-2" onChange={onChange} autoIndex={0} previewName="Casual Area" />);
    expect(screen.getByRole('radio', { name: 'Theme pink' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: /Automatic/ }));
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole('radio', { name: 'Theme cyan' }));
    expect(onChange).toHaveBeenLastCalledWith('theme-6');
    fireEvent.change(screen.getByLabelText('Custom header color'), { target: { value: '#AA3366' } });
    expect(onChange).toHaveBeenLastCalledWith('#aa3366');
  });

  it('previews the name in the chosen color', () => {
    render(<CategoryColorPicker value="#aa3366" onChange={() => {}} autoIndex={0} previewName="Casual Area" />);
    expect((screen.getByText('Casual Area') as HTMLElement).style.color).toBe('rgb(170, 51, 102)');
  });

  it('offers Default for channels and previews with the normal color', () => {
    const onChange = vi.fn();
    render(<CategoryColorPicker value={null} onChange={onChange} previewName="# dnd-session" label="Name color" unsetLabel="Default" unsetColor="rgb(1, 2, 3)" previewClassName="text-sm" />);
    expect(screen.getByRole('radiogroup', { name: 'Name color' })).toBeTruthy();
    expect((screen.getByText('# dnd-session') as HTMLElement).style.color).toBe('rgb(1, 2, 3)');
    fireEvent.click(screen.getByRole('radio', { name: 'Theme green' }));
    expect(onChange).toHaveBeenLastCalledWith('theme-3');
    fireEvent.change(screen.getByLabelText('Custom name color'), { target: { value: '#B91C1C' } });
    expect(onChange).toHaveBeenLastCalledWith('#b91c1c');
  });
});
