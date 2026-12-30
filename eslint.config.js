import parser from '@babel/eslint-parser'
import js from '@eslint/js'

export default [{
  files:['src/**/*.ts','vite.config.ts'],
  ignores:['**/*.d.ts'],
  languageOptions:{
    parser,
    parserOptions:{
      requireConfigFile:false,
      babelOptions:{plugins:['@babel/plugin-syntax-typescript']},
    },
  },
  rules:{
    ...js.configs.recommended.rules,
    // These rules cannot distinguish type references and runtime bindings.
    'no-undef':'off',
    'no-unused-vars':'off',
    'no-redeclare':'off',
    'no-empty':['error',{allowEmptyCatch:true}],
  },
}]
