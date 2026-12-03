import { renderRouter, screen } from 'expo-router/testing-library';

import RootLayout from '../src/app/_layout';
import HomeScreen from '../src/app';

jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null) }));
jest.mock('expo-file-system', () => ({
  Paths: { document: 'documents' },
  File: class { readonly exists = false; },
}));

const configuredOrigin = process.env.EXPO_PUBLIC_DAYFLOW_API_URL;
const routes = { _layout: RootLayout, index: HomeScreen };

afterEach(() => {
  if (configuredOrigin === undefined) delete process.env.EXPO_PUBLIC_DAYFLOW_API_URL;
  else process.env.EXPO_PUBLIC_DAYFLOW_API_URL = configuredOrigin;
});

describe('DayFlow app entry point', () => {
  it('renders the DayFlow heading and explains an absent backend configuration', async () => {
    delete process.env.EXPO_PUBLIC_DAYFLOW_API_URL;
    await renderRouter(routes);

    expect(screen.getByRole('header', { name: 'DayFlow' })).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent(/server address is missing or invalid/);
  });

  it('shows the sign-in form when no secure session is saved', async () => {
    process.env.EXPO_PUBLIC_DAYFLOW_API_URL = 'https://dayflow.example.test';
    await renderRouter(routes);

    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });
});
