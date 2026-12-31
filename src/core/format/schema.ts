/**
 * spark's messages, generated from proto/ by `npm run schema`. Do not edit.
 *
 * @author Braydon (Rainnny)
 */
export const SCHEMA = {
    "nested": {
        "spark": {
            "options": {
                "java_package": "me.lucko.spark.proto",
                "java_outer_classname": "SparkProtos"
            },
            "nested": {
                "SamplerData": {
                    "fields": {
                        "metadata": {
                            "type": "SamplerMetadata",
                            "id": 1
                        },
                        "threads": {
                            "rule": "repeated",
                            "type": "ThreadNode",
                            "id": 2
                        },
                        "class_sources": {
                            "keyType": "string",
                            "type": "string",
                            "id": 3
                        },
                        "method_sources": {
                            "keyType": "string",
                            "type": "string",
                            "id": 4
                        },
                        "line_sources": {
                            "keyType": "string",
                            "type": "string",
                            "id": 5
                        },
                        "time_windows": {
                            "rule": "repeated",
                            "type": "int32",
                            "id": 6
                        },
                        "time_window_statistics": {
                            "keyType": "int32",
                            "type": "WindowStatistics",
                            "id": 7
                        },
                        "channel_info": {
                            "type": "SocketChannelInfo",
                            "id": 8
                        }
                    }
                },
                "SamplerMetadata": {
                    "fields": {
                        "creator": {
                            "type": "CommandSenderMetadata",
                            "id": 1
                        },
                        "start_time": {
                            "type": "int64",
                            "id": 2
                        },
                        "interval": {
                            "type": "int32",
                            "id": 3
                        },
                        "thread_dumper": {
                            "type": "ThreadDumper",
                            "id": 4
                        },
                        "data_aggregator": {
                            "type": "DataAggregator",
                            "id": 5
                        },
                        "comment": {
                            "type": "string",
                            "id": 6
                        },
                        "platform_metadata": {
                            "type": "PlatformMetadata",
                            "id": 7
                        },
                        "platform_statistics": {
                            "type": "PlatformStatistics",
                            "id": 8
                        },
                        "system_statistics": {
                            "type": "SystemStatistics",
                            "id": 9
                        },
                        "server_configurations": {
                            "keyType": "string",
                            "type": "string",
                            "id": 10
                        },
                        "end_time": {
                            "type": "int64",
                            "id": 11
                        },
                        "number_of_ticks": {
                            "type": "int32",
                            "id": 12
                        },
                        "sources": {
                            "keyType": "string",
                            "type": "PluginOrModMetadata",
                            "id": 13
                        },
                        "extra_platform_metadata": {
                            "keyType": "string",
                            "type": "string",
                            "id": 14
                        },
                        "sampler_mode": {
                            "type": "SamplerMode",
                            "id": 15
                        },
                        "sampler_engine": {
                            "type": "SamplerEngine",
                            "id": 16
                        },
                        "sampler_engine_version": {
                            "type": "string",
                            "id": 17
                        },
                        "metrics": {
                            "type": "Metrics",
                            "id": 18
                        }
                    },
                    "nested": {
                        "ThreadDumper": {
                            "fields": {
                                "type": {
                                    "type": "Type",
                                    "id": 1
                                },
                                "ids": {
                                    "rule": "repeated",
                                    "type": "int64",
                                    "id": 2
                                },
                                "patterns": {
                                    "rule": "repeated",
                                    "type": "string",
                                    "id": 3
                                }
                            },
                            "nested": {
                                "Type": {
                                    "values": {
                                        "ALL": 0,
                                        "SPECIFIC": 1,
                                        "REGEX": 2
                                    }
                                }
                            }
                        },
                        "DataAggregator": {
                            "fields": {
                                "type": {
                                    "type": "Type",
                                    "id": 1
                                },
                                "thread_grouper": {
                                    "type": "ThreadGrouper",
                                    "id": 2
                                },
                                "tick_length_threshold": {
                                    "type": "int64",
                                    "id": 3
                                },
                                "number_of_included_ticks": {
                                    "type": "int32",
                                    "id": 4
                                }
                            },
                            "nested": {
                                "Type": {
                                    "values": {
                                        "SIMPLE": 0,
                                        "TICKED": 1
                                    }
                                },
                                "ThreadGrouper": {
                                    "values": {
                                        "BY_NAME": 0,
                                        "BY_POOL": 1,
                                        "AS_ONE": 2
                                    }
                                }
                            }
                        },
                        "SamplerMode": {
                            "values": {
                                "EXECUTION": 0,
                                "ALLOCATION": 1,
                                "LOCK": 2
                            }
                        },
                        "SamplerEngine": {
                            "values": {
                                "JAVA": 0,
                                "ASYNC": 1
                            }
                        }
                    }
                },
                "ThreadNode": {
                    "fields": {
                        "name": {
                            "type": "string",
                            "id": 1
                        },
                        "children": {
                            "rule": "repeated",
                            "type": "StackTraceNode",
                            "id": 3
                        },
                        "times": {
                            "rule": "repeated",
                            "type": "double",
                            "id": 4
                        },
                        "children_refs": {
                            "rule": "repeated",
                            "type": "int32",
                            "id": 5
                        }
                    },
                    "reserved": [
                        [
                            2,
                            2
                        ],
                        "time"
                    ]
                },
                "StackTraceNode": {
                    "fields": {
                        "class_name": {
                            "type": "string",
                            "id": 3
                        },
                        "method_name": {
                            "type": "string",
                            "id": 4
                        },
                        "parent_line_number": {
                            "type": "int32",
                            "id": 5
                        },
                        "line_number": {
                            "type": "int32",
                            "id": 6
                        },
                        "method_desc": {
                            "type": "string",
                            "id": 7
                        },
                        "times": {
                            "rule": "repeated",
                            "type": "double",
                            "id": 8
                        },
                        "children_refs": {
                            "rule": "repeated",
                            "type": "int32",
                            "id": 9
                        }
                    },
                    "reserved": [
                        [
                            1,
                            1
                        ],
                        [
                            2,
                            2
                        ],
                        "time",
                        "children"
                    ]
                },
                "HeapData": {
                    "fields": {
                        "metadata": {
                            "type": "HeapMetadata",
                            "id": 1
                        },
                        "entries": {
                            "rule": "repeated",
                            "type": "HeapEntry",
                            "id": 2
                        }
                    }
                },
                "HeapMetadata": {
                    "fields": {
                        "creator": {
                            "type": "CommandSenderMetadata",
                            "id": 1
                        },
                        "platform_metadata": {
                            "type": "PlatformMetadata",
                            "id": 2
                        },
                        "platform_statistics": {
                            "type": "PlatformStatistics",
                            "id": 3
                        },
                        "system_statistics": {
                            "type": "SystemStatistics",
                            "id": 4
                        },
                        "generated_time": {
                            "type": "int64",
                            "id": 5
                        },
                        "server_configurations": {
                            "keyType": "string",
                            "type": "string",
                            "id": 6
                        },
                        "sources": {
                            "keyType": "string",
                            "type": "PluginOrModMetadata",
                            "id": 7
                        },
                        "extra_platform_metadata": {
                            "keyType": "string",
                            "type": "string",
                            "id": 8
                        },
                        "metrics": {
                            "type": "Metrics",
                            "id": 9
                        }
                    }
                },
                "HeapEntry": {
                    "fields": {
                        "order": {
                            "type": "int32",
                            "id": 1
                        },
                        "instances": {
                            "type": "int32",
                            "id": 2
                        },
                        "size": {
                            "type": "int64",
                            "id": 3
                        },
                        "type": {
                            "type": "string",
                            "id": 4
                        }
                    }
                },
                "PlatformMetadata": {
                    "fields": {
                        "type": {
                            "type": "Type",
                            "id": 1
                        },
                        "name": {
                            "type": "string",
                            "id": 2
                        },
                        "version": {
                            "type": "string",
                            "id": 3
                        },
                        "minecraft_version": {
                            "type": "string",
                            "id": 4
                        },
                        "spark_data_version": {
                            "type": "int32",
                            "id": 7
                        },
                        "brand": {
                            "type": "string",
                            "id": 8
                        },
                        "spark_version": {
                            "type": "string",
                            "id": 9
                        }
                    },
                    "reserved": [
                        [
                            5,
                            5
                        ],
                        [
                            6,
                            6
                        ],
                        "n_cpus",
                        "heap_usage"
                    ],
                    "nested": {
                        "Type": {
                            "values": {
                                "SERVER": 0,
                                "CLIENT": 1,
                                "PROXY": 2,
                                "APPLICATION": 3
                            }
                        }
                    }
                },
                "SystemStatistics": {
                    "fields": {
                        "cpu": {
                            "type": "Cpu",
                            "id": 1
                        },
                        "memory": {
                            "type": "Memory",
                            "id": 2
                        },
                        "gc": {
                            "keyType": "string",
                            "type": "Gc",
                            "id": 3
                        },
                        "disk": {
                            "type": "Disk",
                            "id": 4
                        },
                        "os": {
                            "type": "Os",
                            "id": 5
                        },
                        "java": {
                            "type": "Java",
                            "id": 6
                        },
                        "uptime": {
                            "type": "int64",
                            "id": 7
                        },
                        "net": {
                            "keyType": "string",
                            "type": "NetInterface",
                            "id": 8
                        },
                        "jvm": {
                            "type": "Jvm",
                            "id": 9
                        }
                    },
                    "nested": {
                        "Cpu": {
                            "fields": {
                                "threads": {
                                    "type": "int32",
                                    "id": 1
                                },
                                "process_usage": {
                                    "type": "Usage",
                                    "id": 2
                                },
                                "system_usage": {
                                    "type": "Usage",
                                    "id": 3
                                },
                                "model_name": {
                                    "type": "string",
                                    "id": 4
                                }
                            },
                            "nested": {
                                "Usage": {
                                    "fields": {
                                        "last1m": {
                                            "type": "double",
                                            "id": 1
                                        },
                                        "last15m": {
                                            "type": "double",
                                            "id": 2
                                        }
                                    }
                                }
                            }
                        },
                        "Memory": {
                            "fields": {
                                "physical": {
                                    "type": "MemoryPool",
                                    "id": 1
                                },
                                "swap": {
                                    "type": "MemoryPool",
                                    "id": 2
                                }
                            },
                            "nested": {
                                "MemoryPool": {
                                    "fields": {
                                        "used": {
                                            "type": "int64",
                                            "id": 1
                                        },
                                        "total": {
                                            "type": "int64",
                                            "id": 2
                                        }
                                    }
                                }
                            }
                        },
                        "Gc": {
                            "fields": {
                                "total": {
                                    "type": "int64",
                                    "id": 1
                                },
                                "avg_time": {
                                    "type": "double",
                                    "id": 2
                                },
                                "avg_frequency": {
                                    "type": "double",
                                    "id": 3
                                }
                            }
                        },
                        "Disk": {
                            "fields": {
                                "used": {
                                    "type": "int64",
                                    "id": 1
                                },
                                "total": {
                                    "type": "int64",
                                    "id": 2
                                }
                            }
                        },
                        "Os": {
                            "fields": {
                                "arch": {
                                    "type": "string",
                                    "id": 1
                                },
                                "name": {
                                    "type": "string",
                                    "id": 2
                                },
                                "version": {
                                    "type": "string",
                                    "id": 3
                                }
                            }
                        },
                        "Java": {
                            "fields": {
                                "vendor": {
                                    "type": "string",
                                    "id": 1
                                },
                                "version": {
                                    "type": "string",
                                    "id": 2
                                },
                                "vendor_version": {
                                    "type": "string",
                                    "id": 3
                                },
                                "vm_args": {
                                    "type": "string",
                                    "id": 4
                                }
                            }
                        },
                        "Jvm": {
                            "fields": {
                                "name": {
                                    "type": "string",
                                    "id": 1
                                },
                                "vendor": {
                                    "type": "string",
                                    "id": 2
                                },
                                "version": {
                                    "type": "string",
                                    "id": 3
                                }
                            }
                        },
                        "NetInterface": {
                            "fields": {
                                "rx_bytes_per_second": {
                                    "type": "RollingAverageValues",
                                    "id": 1
                                },
                                "tx_bytes_per_second": {
                                    "type": "RollingAverageValues",
                                    "id": 2
                                },
                                "rx_packets_per_second": {
                                    "type": "RollingAverageValues",
                                    "id": 3
                                },
                                "tx_packets_per_second": {
                                    "type": "RollingAverageValues",
                                    "id": 4
                                }
                            }
                        }
                    }
                },
                "PlatformStatistics": {
                    "fields": {
                        "memory": {
                            "type": "Memory",
                            "id": 1
                        },
                        "gc": {
                            "keyType": "string",
                            "type": "Gc",
                            "id": 2
                        },
                        "uptime": {
                            "type": "int64",
                            "id": 3
                        },
                        "tps": {
                            "type": "Tps",
                            "id": 4
                        },
                        "mspt": {
                            "type": "Mspt",
                            "id": 5
                        },
                        "ping": {
                            "type": "Ping",
                            "id": 6
                        },
                        "player_count": {
                            "type": "int64",
                            "id": 7
                        },
                        "world": {
                            "type": "WorldStatistics",
                            "id": 8
                        },
                        "online_mode": {
                            "type": "OnlineMode",
                            "id": 9
                        }
                    },
                    "nested": {
                        "Memory": {
                            "fields": {
                                "heap": {
                                    "type": "MemoryUsage",
                                    "id": 1
                                },
                                "non_heap": {
                                    "type": "MemoryUsage",
                                    "id": 2
                                },
                                "pools": {
                                    "rule": "repeated",
                                    "type": "MemoryPool",
                                    "id": 3
                                },
                                "alloc_bps_last1m": {
                                    "type": "RollingAverageValues",
                                    "id": 4
                                },
                                "alloc_bps_last5m": {
                                    "type": "RollingAverageValues",
                                    "id": 5
                                },
                                "alloc_bps_last15m": {
                                    "type": "RollingAverageValues",
                                    "id": 6
                                }
                            },
                            "nested": {
                                "MemoryPool": {
                                    "fields": {
                                        "name": {
                                            "type": "string",
                                            "id": 1
                                        },
                                        "usage": {
                                            "type": "MemoryUsage",
                                            "id": 2
                                        },
                                        "collection_usage": {
                                            "type": "MemoryUsage",
                                            "id": 3
                                        }
                                    }
                                }
                            }
                        },
                        "Gc": {
                            "fields": {
                                "total": {
                                    "type": "int64",
                                    "id": 1
                                },
                                "avg_time": {
                                    "type": "double",
                                    "id": 2
                                },
                                "avg_frequency": {
                                    "type": "double",
                                    "id": 3
                                }
                            }
                        },
                        "Tps": {
                            "fields": {
                                "last1m": {
                                    "type": "double",
                                    "id": 1
                                },
                                "last5m": {
                                    "type": "double",
                                    "id": 2
                                },
                                "last15m": {
                                    "type": "double",
                                    "id": 3
                                },
                                "game_target_tps": {
                                    "type": "int32",
                                    "id": 4
                                }
                            }
                        },
                        "Mspt": {
                            "fields": {
                                "last1m": {
                                    "type": "RollingAverageValues",
                                    "id": 1
                                },
                                "last5m": {
                                    "type": "RollingAverageValues",
                                    "id": 2
                                },
                                "game_max_ideal_mspt": {
                                    "type": "int32",
                                    "id": 3
                                }
                            }
                        },
                        "Ping": {
                            "fields": {
                                "last15m": {
                                    "type": "RollingAverageValues",
                                    "id": 1
                                }
                            }
                        },
                        "OnlineMode": {
                            "values": {
                                "UNKNOWN": 0,
                                "OFFLINE": 1,
                                "ONLINE": 2
                            }
                        }
                    }
                },
                "WorldStatistics": {
                    "fields": {
                        "total_entities": {
                            "type": "int32",
                            "id": 1
                        },
                        "entity_counts": {
                            "keyType": "string",
                            "type": "int32",
                            "id": 2
                        },
                        "worlds": {
                            "rule": "repeated",
                            "type": "World",
                            "id": 3
                        },
                        "game_rules": {
                            "rule": "repeated",
                            "type": "GameRule",
                            "id": 4
                        },
                        "data_packs": {
                            "rule": "repeated",
                            "type": "DataPack",
                            "id": 5
                        }
                    },
                    "nested": {
                        "World": {
                            "fields": {
                                "name": {
                                    "type": "string",
                                    "id": 1
                                },
                                "total_entities": {
                                    "type": "int32",
                                    "id": 2
                                },
                                "regions": {
                                    "rule": "repeated",
                                    "type": "Region",
                                    "id": 3
                                }
                            }
                        },
                        "Region": {
                            "fields": {
                                "total_entities": {
                                    "type": "int32",
                                    "id": 1
                                },
                                "chunks": {
                                    "rule": "repeated",
                                    "type": "Chunk",
                                    "id": 2
                                }
                            }
                        },
                        "Chunk": {
                            "fields": {
                                "x": {
                                    "type": "int32",
                                    "id": 1
                                },
                                "z": {
                                    "type": "int32",
                                    "id": 2
                                },
                                "total_entities": {
                                    "type": "int32",
                                    "id": 3
                                },
                                "entity_counts": {
                                    "keyType": "string",
                                    "type": "int32",
                                    "id": 4
                                }
                            }
                        },
                        "GameRule": {
                            "fields": {
                                "name": {
                                    "type": "string",
                                    "id": 1
                                },
                                "default_value": {
                                    "type": "string",
                                    "id": 2
                                },
                                "world_values": {
                                    "keyType": "string",
                                    "type": "string",
                                    "id": 3
                                }
                            }
                        },
                        "DataPack": {
                            "fields": {
                                "name": {
                                    "type": "string",
                                    "id": 1
                                },
                                "description": {
                                    "type": "string",
                                    "id": 2
                                },
                                "source": {
                                    "type": "string",
                                    "id": 3
                                },
                                "builtin": {
                                    "type": "bool",
                                    "id": 4
                                }
                            }
                        }
                    }
                },
                "WindowStatistics": {
                    "fields": {
                        "ticks": {
                            "type": "int32",
                            "id": 1
                        },
                        "cpu_process": {
                            "type": "double",
                            "id": 2
                        },
                        "cpu_system": {
                            "type": "double",
                            "id": 3
                        },
                        "tps": {
                            "type": "double",
                            "id": 4
                        },
                        "mspt_median": {
                            "type": "double",
                            "id": 5
                        },
                        "mspt_max": {
                            "type": "double",
                            "id": 6
                        },
                        "players": {
                            "type": "int32",
                            "id": 7
                        },
                        "entities": {
                            "type": "int32",
                            "id": 8
                        },
                        "tile_entities": {
                            "type": "int32",
                            "id": 9
                        },
                        "chunks": {
                            "type": "int32",
                            "id": 10
                        },
                        "start_time": {
                            "type": "int64",
                            "id": 11
                        },
                        "end_time": {
                            "type": "int64",
                            "id": 12
                        },
                        "duration": {
                            "type": "int32",
                            "id": 13
                        }
                    }
                },
                "RollingAverageValues": {
                    "fields": {
                        "mean": {
                            "type": "double",
                            "id": 1
                        },
                        "max": {
                            "type": "double",
                            "id": 2
                        },
                        "min": {
                            "type": "double",
                            "id": 3
                        },
                        "median": {
                            "type": "double",
                            "id": 4
                        },
                        "percentile95": {
                            "type": "double",
                            "id": 5
                        }
                    }
                },
                "MemoryUsage": {
                    "fields": {
                        "used": {
                            "type": "int64",
                            "id": 1
                        },
                        "committed": {
                            "type": "int64",
                            "id": 2
                        },
                        "init": {
                            "type": "int64",
                            "id": 3
                        },
                        "max": {
                            "type": "int64",
                            "id": 4
                        }
                    }
                },
                "DoubleMetricSeries": {
                    "fields": {
                        "start_timestamp_ms": {
                            "type": "int64",
                            "id": 1
                        },
                        "timestamp_deltas_ms": {
                            "rule": "repeated",
                            "type": "uint32",
                            "id": 2
                        },
                        "values": {
                            "rule": "repeated",
                            "type": "double",
                            "id": 3
                        }
                    }
                },
                "AveragesMetricSeries": {
                    "fields": {
                        "start_timestamp_ms": {
                            "type": "int64",
                            "id": 1
                        },
                        "timestamp_deltas_ms": {
                            "rule": "repeated",
                            "type": "uint32",
                            "id": 2
                        },
                        "values": {
                            "rule": "repeated",
                            "type": "RollingAverageValues",
                            "id": 3
                        }
                    }
                },
                "MemoryUsageMetricSeries": {
                    "fields": {
                        "start_timestamp_ms": {
                            "type": "int64",
                            "id": 1
                        },
                        "timestamp_deltas_ms": {
                            "rule": "repeated",
                            "type": "uint32",
                            "id": 2
                        },
                        "values": {
                            "rule": "repeated",
                            "type": "MemoryUsage",
                            "id": 3
                        }
                    }
                },
                "WorldInfoMetricSeries": {
                    "fields": {
                        "start_timestamp_ms": {
                            "type": "int64",
                            "id": 1
                        },
                        "timestamp_deltas_ms": {
                            "rule": "repeated",
                            "type": "uint32",
                            "id": 2
                        },
                        "values": {
                            "rule": "repeated",
                            "type": "Values",
                            "id": 3
                        }
                    },
                    "nested": {
                        "Values": {
                            "fields": {
                                "players": {
                                    "type": "int32",
                                    "id": 1
                                },
                                "entities": {
                                    "type": "int32",
                                    "id": 2
                                },
                                "tile_entities": {
                                    "type": "int32",
                                    "id": 3
                                },
                                "chunks": {
                                    "type": "int32",
                                    "id": 4
                                }
                            }
                        }
                    }
                },
                "Metrics": {
                    "fields": {
                        "tps": {
                            "type": "DoubleMetricSeries",
                            "id": 1
                        },
                        "tick_duration": {
                            "type": "AveragesMetricSeries",
                            "id": 2
                        },
                        "cpu_usage_process": {
                            "type": "DoubleMetricSeries",
                            "id": 3
                        },
                        "cpu_usage_system": {
                            "type": "DoubleMetricSeries",
                            "id": 4
                        },
                        "memory_usage_heap": {
                            "type": "MemoryUsageMetricSeries",
                            "id": 5
                        },
                        "memory_usage_non_heap": {
                            "type": "MemoryUsageMetricSeries",
                            "id": 6
                        },
                        "memory_allocation": {
                            "type": "DoubleMetricSeries",
                            "id": 7
                        },
                        "world_info": {
                            "type": "WorldInfoMetricSeries",
                            "id": 8
                        },
                        "player_ping": {
                            "type": "AveragesMetricSeries",
                            "id": 9
                        }
                    }
                },
                "CommandSenderMetadata": {
                    "fields": {
                        "type": {
                            "type": "Type",
                            "id": 1
                        },
                        "name": {
                            "type": "string",
                            "id": 2
                        },
                        "unique_id": {
                            "type": "string",
                            "id": 3
                        }
                    },
                    "nested": {
                        "Type": {
                            "values": {
                                "OTHER": 0,
                                "PLAYER": 1
                            }
                        }
                    }
                },
                "PluginOrModMetadata": {
                    "fields": {
                        "name": {
                            "type": "string",
                            "id": 1
                        },
                        "version": {
                            "type": "string",
                            "id": 2
                        },
                        "author": {
                            "type": "string",
                            "id": 3
                        },
                        "description": {
                            "type": "string",
                            "id": 4
                        },
                        "builtin": {
                            "type": "bool",
                            "id": 5
                        }
                    }
                },
                "HealthData": {
                    "fields": {
                        "metadata": {
                            "type": "HealthMetadata",
                            "id": 1
                        },
                        "time_window_statistics": {
                            "keyType": "int32",
                            "type": "WindowStatistics",
                            "id": 2
                        },
                        "channel_info": {
                            "type": "SocketChannelInfo",
                            "id": 3
                        }
                    }
                },
                "HealthMetadata": {
                    "fields": {
                        "creator": {
                            "type": "CommandSenderMetadata",
                            "id": 1
                        },
                        "platform_metadata": {
                            "type": "PlatformMetadata",
                            "id": 2
                        },
                        "platform_statistics": {
                            "type": "PlatformStatistics",
                            "id": 3
                        },
                        "system_statistics": {
                            "type": "SystemStatistics",
                            "id": 4
                        },
                        "generated_time": {
                            "type": "int64",
                            "id": 5
                        },
                        "server_configurations": {
                            "keyType": "string",
                            "type": "string",
                            "id": 6
                        },
                        "sources": {
                            "keyType": "string",
                            "type": "PluginOrModMetadata",
                            "id": 7
                        },
                        "extra_platform_metadata": {
                            "keyType": "string",
                            "type": "string",
                            "id": 8
                        },
                        "metrics": {
                            "type": "Metrics",
                            "id": 9
                        }
                    }
                },
                "SocketChannelInfo": {
                    "fields": {
                        "channel_id": {
                            "type": "string",
                            "id": 1
                        },
                        "public_key": {
                            "type": "bytes",
                            "id": 2
                        }
                    }
                }
            }
        }
    }
};
