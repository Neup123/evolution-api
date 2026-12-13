import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Execute the exact selected production method bodies, with synthetic dependencies.
// This avoids server.module side effects. It is not a full service import, database,
// real socket or connected WhatsApp test.
export function fixtureClass(path: string, name: string, methods: string[], dependencies: Record<string, unknown>) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const original = source.statements.find(
    (node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === name,
  );
  assert.ok(original, name);
  const selected = methods.map((method) => {
    const member = original.members.find(
      (node): node is ts.MethodDeclaration | ts.PropertyDeclaration =>
        (ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) &&
        ts.isIdentifier(node.name) && node.name.text === method,
    );
    assert.ok(member, method);
    return member.getText(source);
  });
  const result = ts.transpileModule('class Fixture {\n' + selected.join('\n') + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics?.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
  return new Function(...Object.keys(dependencies), result.outputText + '\nreturn Fixture;')(
    ...Object.values(dependencies),
  );
}
