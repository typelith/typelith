ENTRY(reset)
SECTIONS {
  . = 0x10000000;
  .vectors : { KEEP(*(.vectors)) }
  ASSERT(ADDR(.vectors) == 0x10000000, "reset vector moved")
  .ARM.exidx : { *(.ARM.exidx*) }
  .text : { *(.text .text.*) }
  .rodata : { *(.rodata .rodata.*) }
  . = 0x30000000;
  .data : { *(.data .data.*) }
  .bss (NOLOAD) : { *(.bss .bss.*) }
}
