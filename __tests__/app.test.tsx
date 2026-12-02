import { renderRouter, screen } from 'expo-router/testing-library';

describe('DayFlow app entry point', () => {
  it('renders the home route with an accessible DayFlow heading', async () => {
    await renderRouter('./src/app');

    expect(screen.getByRole('header', { name: 'DayFlow' })).toBeTruthy();
  });
});
