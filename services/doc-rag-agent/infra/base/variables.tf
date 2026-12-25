variable "image" {
  description = "Initial container image for the task definition (CI deploys newer tags)"
  type        = string
}

variable "gemini_model" {
  description = "Value of the GEMINI_MODEL environment variable"
  type        = string
}