# The JVM services' base image: Temurin's JRE on distroless Debian (see services/README.md).
# TEMURIN_VERSION is temurinVersion in services/gradle.properties.
ARG TEMURIN_VERSION
FROM eclipse-temurin:${TEMURIN_VERSION}-jre AS jre

FROM gcr.io/distroless/cc-debian12@sha256:e5d81ddde149641e2a9ba55be4545bc125c67de07508b03ba4c22e6eb0ded5aa
ENV JAVA_HOME=/opt/java/openjdk
# Jib's entrypoint runs `java` from the PATH.
ENV PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
COPY --from=jre /opt/java/openjdk /opt/java/openjdk
