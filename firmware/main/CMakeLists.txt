if(NOT EXISTS "${CMAKE_CURRENT_LIST_DIR}/generated_config.h")
  message(FATAL_ERROR "Build-Konfiguration fehlt. Firmware über den Growboss-Builder erzeugen.")
endif()
idf_component_register(SRCS "growboss.c" "safety.c" "protocol.c" INCLUDE_DIRS "."
  REQUIRES esp_wifi esp_event esp_netif esp_timer nvs_flash mqtt json esp_adc esp_driver_gpio esp_driver_ledc esp_driver_gptimer lwip)
