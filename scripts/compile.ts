import { readFile, mkdir, writeFile } from 'node:fs/promises';
import solc from 'solc';

export async function compileContract(
  name: 'EduProofRegistry' | 'EduProofVerificationLog' = 'EduProofRegistry'
) {
  const filename = `${name}.sol`;
  const source = await readFile(new URL(`../contracts/${filename}`, import.meta.url), 'utf8');
  const output = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: 'Solidity',
        sources: { [filename]: { content: source } },
        settings: {
          optimizer: { enabled: true, runs: 200 },
          evmVersion: 'shanghai',
          outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } }
        }
      })
    )
  );
  const errors = output.errors?.filter((e: { severity: string }) => e.severity === 'error');
  if (errors?.length) throw new Error(JSON.stringify(errors));
  const built = output.contracts[filename][name];
  return { abi: built.abi, bytecode: `0x${built.evm.bytecode.object}` };
}

if (process.argv[1]?.replaceAll('\\', '/').endsWith('/scripts/compile.ts')) {
  const artifact = await compileContract();
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/EduProofRegistry.json', JSON.stringify(artifact, null, 2));
  console.log(`Compiled EduProofRegistry with solc ${solc.version()}`);
}
