import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";

const SETUP = `# from the Noctis source folder
npm install
npm run build:compiler

# run without installing a command
node compiler/dist/noctis.mjs run examples/hello.noct

# or put \`noctis\` on your PATH
npm link
noctis run examples/hello.noct

# make a project and run its tests
noctis new myapp
cd myapp
noctis run main.noct
noctis test
`;

const FROM_SOURCE = `git clone <this repository>
cd noctis
npm install
npm run build:compiler
npm test
node benchmarks/run.mjs
`;

const CHECK = `noctis --version
# Noctis 0.1.0 (edition 2027)

noctis guide
noctis explain E040
`;

export function Install() {
  return (
    <VStack gap={6}>
      <VStack gap={2}>
        <Heading level={1}>Install</Heading>
        <Text>
          Noctis 0.1 is a source checkout with a Node command line tool and a C backend. The npm
          package is not published yet, so the commands below use the repository. The browser
          playground needs no install.
        </Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>What you need</Heading>
        <Text>- Node 20 or newer (tested on Node 24) and npm.</Text>
        <Text>- gcc to build native programs. g++ is used when you link C++ files.</Text>
        <Text>- A browser for the WebAssembly playground. No C toolchain is needed for it.</Text>
        <Text type="supporting">
          The compiler and the website were built and tested on Linux with Node 24.22 and gcc
          13.3. Other systems are not tested yet.
        </Text>
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Set it up</Heading>
        <CodeBlock code={SETUP} language="plaintext" title="terminal" hasLineNumbers />
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Check the install</Heading>
        <CodeBlock code={CHECK} language="plaintext" title="terminal" hasLineNumbers />
      </VStack>

      <VStack gap={2}>
        <Heading level={2}>Build from source and run the checks</Heading>
        <Text>
          The compiler test suite builds the compiler, then runs the Node tests against the real
          compiler and gcc. The benchmark script rebuilds the benchmark programs and overwrites{" "}
          <Text type="code" display="inline">benchmarks/results.json</Text> with new measurements.
        </Text>
        <CodeBlock code={FROM_SOURCE} language="plaintext" title="terminal" hasLineNumbers />
        <Text type="supporting">
          Replace the clone line with the address of the repository you use. No public repository
          URL is set in this build.
        </Text>
      </VStack>

      <HStack gap={3} wrap="wrap">
        <Button label="Open the playground" variant="primary" href="/playground" />
        <Button label="Read the guide" href="/docs/start" />
        <Button label="See benchmarks" href="/benchmarks" />
      </HStack>
    </VStack>
  );
}
