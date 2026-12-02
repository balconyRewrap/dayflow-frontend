const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  { ignores: ['android/**', 'ios/**', 'coverage/**', 'expo-env.d.ts'] },
  ...expoConfig,
];
