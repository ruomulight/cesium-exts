import { scatteringGLSL } from "../../atmosphere/hillaire/shaders";
import { LOG_DEPTH_GLSL } from "../../atmosphere/shared/logDepth";
import { cloudDensityGLSL } from "./density";

export const shared = [scatteringGLSL, LOG_DEPTH_GLSL, cloudDensityGLSL].join("\n");
