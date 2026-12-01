# The programs' binaries, IDLs and TypeScript types, copied from target/. Nothing runs it: a build
# that reuses the programs copies these files back into target/ (.ci/reusable-images.sh).
FROM scratch
COPY deploy/*.so /deploy/
COPY idl/*.json /idl/
COPY types/*.ts /types/
