//@ts-check

'use strict';

const path = require('path');

/** @typedef {import('webpack').Configuration} WebpackConfig **/

/** The extension host bundle. @type WebpackConfig */
const extensionConfig = {
  target: 'node', // VS Code extensions run in a Node.js-context 📖 -> https://webpack.js.org/configuration/node/
  mode: 'none', // this leaves the source code as close as possible to the original (when packaging we set this to 'production')

  entry: './src/extension.ts',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'extension.js',
    libraryTarget: 'commonjs2'
  },
  externals: {
    // the vscode-module is created on-the-fly and must be excluded, 📖 -> https://webpack.js.org/configuration/externals/
    vscode: 'commonjs vscode'
  },
  resolve: {
    extensions: ['.ts', '.js']
  },
  module: {
    rules: [{ test: /\.ts$/, exclude: /node_modules/, use: [{ loader: 'ts-loader' }] }]
  },
  devtool: 'nosources-source-map',
  infrastructureLogging: {
    level: 'log' // enables logging required for problem matchers
  }
};

/**
 * The Claude Code hook, a standalone script that Claude Code launches as its own process. Built
 * separately from the extension because it must not reference the `vscode` module, and because it
 * needs the real `__dirname` at runtime — it is copied into the extension's global storage
 * directory and locates the listener registry relative to itself.
 *
 * @type WebpackConfig
 */
const hookConfig = {
  target: 'node',
  mode: 'none',

  entry: './src/hookScript.ts',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'hook.js'
  },
  node: {
    __dirname: false,
    __filename: false
  },
  resolve: {
    extensions: ['.ts', '.js']
  },
  module: {
    rules: [{ test: /\.ts$/, exclude: /node_modules/, use: [{ loader: 'ts-loader' }] }]
  },
  // No source map: this file is copied out of the extension directory, so a sibling .map would
  // never be found anyway.
  devtool: false,
  infrastructureLogging: {
    level: 'log'
  }
};

/**
 * The uninstall cleanup script. VS Code runs it as a plain Node process when the extension is
 * removed (`vscode:uninstall` in package.json), which is why it cannot be part of the extension
 * bundle: there is no extension host and no `vscode` module at that point.
 *
 * @type WebpackConfig
 */
const uninstallConfig = {
  target: 'node',
  mode: 'none',

  entry: './src/uninstallScript.ts',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'uninstall.js'
  },
  resolve: {
    extensions: ['.ts', '.js']
  },
  module: {
    rules: [{ test: /\.ts$/, exclude: /node_modules/, use: [{ loader: 'ts-loader' }] }]
  },
  devtool: false,
  infrastructureLogging: {
    level: 'log'
  }
};

module.exports = [extensionConfig, hookConfig, uninstallConfig];
