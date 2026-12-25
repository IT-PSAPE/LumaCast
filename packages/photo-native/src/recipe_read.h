// The flattened recipe, from JavaScript.
#pragma once
#include <napi.h>

#include "recipe_defs.h"

namespace flux {

RecipeDef readRecipe(const Napi::Object& flat);
SpotDef readSpot(const Napi::Object& spot);

}  // namespace flux
